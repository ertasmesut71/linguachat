const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * /api/media/upload-stream (multer). Normal uploads keep working, and malformed
 * multipart requests — truncated body, empty field name, more files than the
 * limit — are answered with 400 (a client error, not a 500 sent to Sentry) and
 * never crash the process. After each bad request the same server must still
 * accept a normal upload.
 */
describe("Multipart upload robustness", () => {
  let app, token;

  beforeEach(async () => {
    ({ app } = buildApp());
    const r = await request(app).post("/api/auth/register")
      .send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: "multi@t.io", password: "Pass1234!", displayName: "Multi" });
    token = r.body.data.accessToken;
  });

  const auth = () => ({ Authorization: `Bearer ${token}` });
  const goodUpload = () => request(app).post("/api/media/upload-stream").set(auth())
    .attach("file", Buffer.from("hello"), { filename: "ok.txt", contentType: "text/plain" });
  const raw = (body, boundary = "XBOUNDARY") => request(app).post("/api/media/upload-stream").set(auth())
    .set("Content-Type", `multipart/form-data; boundary=${boundary}`).send(body);
  const TRUNCATED = "--XBOUNDARY\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\nContent-Type: text/plain\r\n\r\nabc";

  test("normal multipart upload → 201 with file data", async () => {
    const r = await goodUpload();
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ originalName: "ok.txt", mimeType: "text/plain", kind: "document" });
  });

  test("truncated multipart body → 400, server still works", async () => {
    const r = await raw(TRUNCATED);
    expect(r.status).toBe(400);
    expect(r.body.message).toBe("Malformed upload request");
    expect((await goodUpload()).status).toBe(201);
  });

  test("empty field name → 400, server still works", async () => {
    const body = [
      "--XBOUNDARY", "Content-Disposition: form-data; name=\"\"", "", "x",
      "--XBOUNDARY", "Content-Disposition: form-data; name=\"file\"; filename=\"b.txt\"", "Content-Type: text/plain", "", "abc",
      "--XBOUNDARY--", "",
    ].join("\r\n");
    const r = await raw(body);
    expect(r.status).toBe(400);
    expect((await goodUpload()).status).toBe(201);
  });

  test("more files than allowed (files: 1) → 400, server still works", async () => {
    const r = await request(app).post("/api/media/upload-stream").set(auth())
      .attach("file", Buffer.from("1"), { filename: "1.txt", contentType: "text/plain" })
      .attach("file", Buffer.from("2"), { filename: "2.txt", contentType: "text/plain" });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/Too many files/);
    expect((await goodUpload()).status).toBe(201);
  });

  test("no file part → 400", async () => {
    const r = await raw("--XBOUNDARY\r\nContent-Disposition: form-data; name=\"note\"\r\n\r\nhi\r\n--XBOUNDARY--\r\n");
    expect(r.status).toBe(400);
  });

  test("missing boundary → 400", async () => {
    const r = await request(app).post("/api/media/upload-stream").set(auth())
      .set("Content-Type", "multipart/form-data").send("garbage");
    expect(r.status).toBe(400);
  });

  test("bad requests are not logged as unexpected server errors", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      await raw(TRUNCATED);
      expect(spy.mock.calls.some((c) => String(c[0]).includes("Unhandled error"))).toBe(false);
    } finally { spy.mockRestore(); }
  });
});

describe("Upload error mapping", () => {
  const multer = require("multer");
  const { toUploadError } = require("../../server/utils/uploadErrors");

  test("file over the size limit → 413", () => {
    expect(toUploadError(new multer.MulterError("LIMIT_FILE_SIZE", "file"))).toMatchObject({ statusCode: 413, isOperational: true });
  });

  test("other multer limits → 400", () => {
    for (const code of ["LIMIT_FILE_COUNT", "LIMIT_PART_COUNT", "MISSING_FIELD_NAME", "LIMIT_UNEXPECTED_FILE"]) {
      expect(toUploadError(new multer.MulterError(code))).toMatchObject({ statusCode: 400 });
    }
  });

  test("busboy parse errors → 400", () => {
    for (const m of ["Unexpected end of form", "Malformed part header", "Multipart: Boundary not found", "Request aborted"]) {
      expect(toUploadError(new Error(m))).toMatchObject({ statusCode: 400 });
    }
  });

  test("anything else (e.g. disk full) stays an unexpected 500", () => {
    const disk = Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    expect(toUploadError(disk)).toBe(disk);
  });
});
