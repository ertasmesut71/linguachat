const path = require("path");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * sharp 0.35: raster images are still processed (EXIF stripped, thumbnail
 * made). SVGs are never handed to sharp/librsvg: they are stored byte-for-byte,
 * without a thumbnail, and served with a sandboxing CSP so a directly opened
 * SVG can never run script in the app's origin.
 */
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/><script>alert(1)</script></svg>';

describe("processImage with sharp 0.35", () => {
  let mp, sharp;
  beforeEach(() => {
    jest.resetModules();
    mp = require("../../server/utils/mediaProcessing");
    sharp = require("sharp");
  });

  test("SVG never reaches sharp", async () => {
    const spy = jest.fn();
    jest.doMock("sharp", () => spy);
    try {
      jest.resetModules();
      const fresh = require("../../server/utils/mediaProcessing");
      expect(await fresh.processImage(Buffer.from(SVG), "image/svg+xml")).toBeNull();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      jest.dontMock("sharp");
      jest.resetModules();
    }
  });

  test("JPEG: EXIF/GPS stripped, auto-rotated, thumbnail ≤ 320px", async () => {
    // 600x300 image tagged Orientation=6 (rotate 90°) with EXIF metadata
    const input = await sharp({ create: { width: 600, height: 300, channels: 3, background: "#3366cc" } })
      .jpeg().withExif({ IFD0: { Copyright: "secret-owner", Artist: "someone" } }).withMetadata({ orientation: 6 }).toBuffer();
    expect((await sharp(input).metadata()).exif).toBeTruthy();

    const out = await mp.processImage(input, "image/jpeg");
    expect(out.format).toBe("jpeg");
    const meta = await sharp(out.processed).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation === undefined || meta.orientation === 1).toBe(true);
    expect(meta.width).toBe(300);           // rotated by the EXIF orientation
    expect(meta.height).toBe(600);
    const t = await sharp(out.thumbnail).metadata();
    expect(Math.max(t.width, t.height)).toBeLessThanOrEqual(320);
  });

  test("PNG and WebP keep their format", async () => {
    const png = await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer();
    expect((await mp.processImage(png, "image/png")).format).toBe("png");
    const webp = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#fff" } }).webp().toBuffer();
    expect((await mp.processImage(webp, "image/webp")).format).toBe("webp");
  });
});

describe("SVG upload and serving", () => {
  let app, token;
  beforeEach(async () => {
    ({ app } = buildApp());
    const r = await request(app).post("/api/auth/register")
      .send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: "svg@t.io", password: "Pass1234!", displayName: "Svg" });
    token = r.body.data.accessToken;
  });
  const auth = () => ({ Authorization: `Bearer ${token}` });

  test("stored byte-for-byte, no thumbnail, served with a sandboxing CSP", async () => {
    const up = await request(app).post("/api/media/upload").set(auth())
      .send({ data: Buffer.from(SVG).toString("base64"), originalName: "logo.svg", mimeType: "image/svg+xml" });
    expect(up.status).toBe(201);
    expect(up.body.data.thumbnailUrl).toBeNull();

    const r = await request(app).get(up.body.data.url).set(auth()).buffer(true).parse((res, cb) => {
      const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/^image\/svg\+xml/);
    expect(r.body.toString("utf8")).toBe(SVG);
    expect(r.headers["content-security-policy"]).toMatch(/sandbox/);
    expect(r.headers["content-security-policy"]).toMatch(/default-src 'none'/);
  });

  test("raster images are not given the SVG sandbox header", async () => {
    const png = await require("sharp")({ create: { width: 8, height: 8, channels: 3, background: "#0f0" } }).png().toBuffer();
    const up = await request(app).post("/api/media/upload").set(auth())
      .send({ data: png.toString("base64"), originalName: "p.png", mimeType: "image/png" });
    const r = await request(app).get(up.body.data.url).set(auth());
    expect(r.status).toBe(200);
    expect(String(r.headers["content-security-policy"] || "")).not.toMatch(/sandbox/);
  });
});
