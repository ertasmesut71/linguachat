const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * /api/media/upload-stream (multer). Normal uploads keep working, and malformed
 * multipart requests — truncated body, empty field name, more files than the
 * limit — are answered with an error instead of crashing the process. After each
 * bad request the same server must still accept a normal upload.
 */
describe("Multipart upload robustness", () => {
  let app, token;

  beforeEach(async () => {
    ({ app } = buildApp());
    const r = await request(app).post("/api/auth/register")
      .send({ kvkkAccepted: true, email: "multi@t.io", password: "Pass1234!", displayName: "Multi" });
    token = r.body.data.accessToken;
  });

  const auth = () => ({ Authorization: `Bearer ${token}` });
  const goodUpload = () => request(app).post("/api/media/upload-stream").set(auth())
    .attach("file", Buffer.from("hello"), { filename: "ok.txt", contentType: "text/plain" });
  const raw = (body, boundary = "XBOUNDARY") => request(app).post("/api/media/upload-stream").set(auth())
    .set("Content-Type", `multipart/form-data; boundary=${boundary}`).send(body);

  test("normal multipart upload → 201 with file data", async () => {
    const r = await goodUpload();
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ originalName: "ok.txt", mimeType: "text/plain", kind: "document" });
  });

  test("truncated multipart body → error response, server still works", async () => {
    const body = "--XBOUNDARY\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\nContent-Type: text/plain\r\n\r\nabc";
    const r = await raw(body);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect((await goodUpload()).status).toBe(201);
  });

  test("empty field name → error response or ignored, server still works", async () => {
    const body = [
      "--XBOUNDARY", "Content-Disposition: form-data; name=\"\"", "", "x",
      "--XBOUNDARY", "Content-Disposition: form-data; name=\"file\"; filename=\"b.txt\"", "Content-Type: text/plain", "", "abc",
      "--XBOUNDARY--", "",
    ].join("\r\n");
    const r = await raw(body);
    expect(r.status).toBeLessThan(600);
    expect((await goodUpload()).status).toBe(201);
  });

  test("more files than allowed (files: 1) → error response, server still works", async () => {
    const r = await request(app).post("/api/media/upload-stream").set(auth())
      .attach("file", Buffer.from("1"), { filename: "1.txt", contentType: "text/plain" })
      .attach("file", Buffer.from("2"), { filename: "2.txt", contentType: "text/plain" });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect((await goodUpload()).status).toBe(201);
  });

  test("no file part → 400", async () => {
    const r = await raw("--XBOUNDARY\r\nContent-Disposition: form-data; name=\"note\"\r\n\r\nhi\r\n--XBOUNDARY--\r\n");
    expect(r.status).toBe(400);
  });
});
