const http = require("http");
const path = require("path");
const WebSocket = require("ws");
const request = require("supertest");
const { buildApp, createMemoryStore } = require("../helpers/buildApp");
const { signAccessToken } = require("../../server/utils/jwt");

/**
 * File names: stored ASCII-safe in object metadata (S3/R2 headers allow ASCII
 * only), decoded on read, old records (plain or lower-cased keys) still readable,
 * and sent to the browser as a proper Content-Disposition. Photo/video/file
 * messages are not translated and get a short push text.
 */

describe("Storage metadata encoding", () => {
  const { encodeMetaValue, readMetadata, flattenMetadata } = require("../../server/utils/storage")._metadata;

  test("ASCII values are stored unchanged", () => {
    expect(encodeMetaValue("report-2026.pdf")).toBe("report-2026.pdf");
  });

  test("non-ASCII values become ASCII-only and decode back", () => {
    const enc = encodeMetaValue("şarkı ğüİ.pdf");
    expect(enc).toMatch(/^[\x20-\x7E]+$/);
    expect(readMetadata({ originalName: enc }).originalName).toBe("şarkı ğüİ.pdf");
  });

  test("a plain value that happens to start with the marker survives a round trip", () => {
    const flat = flattenMetadata({ originalName: "u8:weird.txt" });
    expect(readMetadata(flat).originalName).toBe("u8:weird.txt");
  });

  test("old R2 records: lower-cased keys, plain values", () => {
    const meta = readMetadata({ originalname: "photo.jpg", uploadedby: "u1", kind: "image" });
    expect(meta.originalName).toBe("photo.jpg");
    expect(meta.uploadedBy).toBe("u1");
    expect(meta.kind).toBe("image");
  });

  test("new R2 records: lower-cased keys, encoded values", () => {
    const meta = readMetadata({ originalname: encodeMetaValue("çiçek.png") });
    expect(meta.originalName).toBe("çiçek.png");
  });
});

describe("Content-Disposition", () => {
  const { contentDisposition } = require("../../server/utils/contentDisposition");

  test("Turkish name: ASCII fallback + exact UTF-8 name", () => {
    const h = contentDisposition("attachment", "şarkı ğüİ.pdf", "application/pdf");
    expect(h).toBe(`attachment; filename="sarki guI.pdf"; filename*=UTF-8''${encodeURIComponent("şarkı ğüİ.pdf")}`);
  });

  test("no stored name → name from the MIME type", () => {
    expect(contentDisposition("attachment", undefined, "image/jpeg")).toContain('filename="image.jpg"');
    expect(contentDisposition("inline", "", "video/mp4")).toContain('filename="video.mp4"');
    expect(contentDisposition("attachment", null, "application/x-unknown")).toContain('filename="file"');
  });

  test("quotes and line breaks cannot break the header", () => {
    const h = contentDisposition("attachment", 'a"b\r\nc.txt', "text/plain");
    expect(h).not.toMatch(/[\r\n]/);
    expect(h).toContain('filename="a_b  c.txt"');
  });
});

describe("Upload and download keep the real file name", () => {
  let app, store, alice;
  beforeEach(async () => {
    ({ app, store } = buildApp());
    const r = await request(app).post("/api/auth/register")
      .send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: "names@t.io", password: "Pass1234!", displayName: "Names" });
    alice = { token: r.body.data.accessToken };
  });

  const nameFrom = (header) => decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(header)[1]);

  test("base64 upload with a Turkish name → download and inline headers carry it", async () => {
    const up = await request(app).post("/api/media/upload").set("Authorization", `Bearer ${alice.token}`)
      .send({ data: Buffer.from("merhaba").toString("base64"), originalName: "şarkı sözleri.txt", mimeType: "text/plain" });
    expect(up.status).toBe(201);
    const dl = await request(app).get(`${up.body.data.url}/download`).set("Authorization", `Bearer ${alice.token}`);
    expect(dl.status).toBe(200);
    expect(nameFrom(dl.headers["content-disposition"])).toBe("şarkı sözleri.txt");
    expect(dl.headers["content-disposition"]).toMatch(/^attachment; filename="sarki sozleri.txt"/);
    const inline = await request(app).get(up.body.data.url).set("Authorization", `Bearer ${alice.token}`);
    expect(inline.headers["content-disposition"]).toMatch(/^inline; /);
    expect(nameFrom(inline.headers["content-disposition"])).toBe("şarkı sözleri.txt");
  });

  test("multipart upload: file name arrives as UTF-8 (multer defParamCharset)", async () => {
    const up = await request(app).post("/api/media/upload-stream").set("Authorization", `Bearer ${alice.token}`)
      .attach("file", Buffer.from("x"), { filename: "çiçek ğüİ.txt", contentType: "text/plain" });
    expect(up.status).toBe(201);
    expect(up.body.data.originalName).toBe("çiçek ğüİ.txt");
    const dl = await request(app).get(`${up.body.data.url}/download`).set("Authorization", `Bearer ${alice.token}`);
    expect(nameFrom(dl.headers["content-disposition"])).toBe("çiçek ğüİ.txt");
  });
});

describe("Photo/video/file messages: no translation, short push text", () => {
  let httpServer, wsAddress, store, pushService, translationService, alice, bob, carol, chat;
  const sockets = [];

  beforeEach(async () => {
    jest.resetModules();
    store = createMemoryStore();
    jest.doMock(path.resolve(__dirname, "../../server/db/store.js"), () => store, { virtual: false });
    const { createSocketServer } = require("../../server/ws/socketServer");
    pushService = require("../../server/utils/push");
    translationService = require("../../server/modules/translation/translation.service");
    jest.spyOn(pushService, "sendPushToUser").mockResolvedValue({ sent: 0 });
    jest.spyOn(translationService, "translateForRecipients");
    httpServer = http.createServer();
    createSocketServer(httpServer);
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    wsAddress = `ws://127.0.0.1:${httpServer.address().port}/ws`;
    alice = await store.createUser({ email: "pa@t.io", passwordHash: "x", displayName: "Alice", primaryLang: "en" });
    bob = await store.createUser({ email: "pb@t.io", passwordHash: "x", displayName: "Bob", primaryLang: "tr" });
    carol = await store.createUser({ email: "pc@t.io", passwordHash: "x", displayName: "Carol", primaryLang: "de" });
    chat = await store.createChat({ type: "group", name: "G", createdBy: alice.id });
    await store.addChatMember({ chatId: chat.id, userId: alice.id, role: "owner", receiveLang: "en" });
    await store.addChatMember({ chatId: chat.id, userId: bob.id, receiveLang: "tr" });
    await store.addChatMember({ chatId: chat.id, userId: carol.id, receiveLang: "de" });
  });

  afterEach(async () => {
    while (sockets.length) sockets.pop().close();
    jest.restoreAllMocks();
    if (httpServer && httpServer.listening) await new Promise((r) => httpServer.close(() => r()));
  });

  function openSocket(userId) {
    const token = signAccessToken({ id: userId, role: "user" });
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${wsAddress}?token=${encodeURIComponent(token)}`);
      ws._events = [];
      ws.on("message", (raw) => { try { ws._events.push(JSON.parse(raw.toString())); } catch {} });
      ws.on("open", () => { sockets.push(ws); resolve(ws); });
      ws.on("error", reject);
    });
  }
  function waitFor(predicate, label, timeoutMs = 3000) {
    return new Promise((resolve, reject) => {
      const start = Date.now();
      (function poll() {
        const v = predicate();
        if (v) return resolve(v);
        if (Date.now() - start > timeoutMs) return reject(new Error(`Timed out waiting for ${label}`));
        setTimeout(poll, 25);
      })();
    });
  }
  const pushBodies = () => Object.fromEntries(pushService.sendPushToUser.mock.calls.map(([uid, p]) => [uid, p.body]));

  async function sendAndWait(sock, payload) {
    sock.send(JSON.stringify({ event: "message:send", payload }));
    await waitFor(() => sock._events.find((e) => e.event === "message:sent" && e.payload.tempId === payload.tempId), "message:sent");
    await waitFor(() => pushService.sendPushToUser.mock.calls.length >= 2, "two pushes");
  }

  test("photo: not translated, push says 📷 Fotoğraf (📷 Photo for a non-Turkish user)", async () => {
    await store.createMediaFile({ fileId: "img-1", kind: "media", uploadedBy: alice.id });
    const a = await openSocket(alice.id);
    await sendAndWait(a, { chatId: chat.id, content: "1796146196531521343707.jpg", type: "image", metadata: { fileId: "img-1", originalName: "1796146196531521343707.jpg" }, tempId: "t1" });
    expect(translationService.translateForRecipients).not.toHaveBeenCalled();
    // No saved interface language: Bob (tr) gets Turkish, Carol (de) English.
    expect(pushBodies()).toEqual({ [bob.id]: "📷 Fotoğraf", [carol.id]: "📷 Photo" });
    const sent = a._events.find((e) => e.event === "message:sent");
    expect(sent.payload.translations).toEqual({});
  });

  test("video and file: short texts, long file names shortened", async () => {
    await store.createMediaFile({ fileId: "vid-1", kind: "media", uploadedBy: alice.id });
    const a = await openSocket(alice.id);
    await sendAndWait(a, { chatId: chat.id, content: "clip.mp4", type: "video", metadata: { fileId: "vid-1" }, tempId: "t2" });
    expect(pushBodies()[bob.id]).toBe("🎥 Video");

    pushService.sendPushToUser.mockClear();
    await store.createMediaFile({ fileId: "doc-1", kind: "media", uploadedBy: alice.id });
    const long = "Yıllık faaliyet raporu ve bütçe taslağı 2026 son.pdf";
    await sendAndWait(a, { chatId: chat.id, content: long, type: "file", metadata: { fileId: "doc-1", originalName: long }, tempId: "t3" });
    const body = pushBodies()[bob.id];
    expect(body.startsWith("📎 Dosya: Yıllık faaliyet")).toBe(true);
    expect(body.endsWith("…")).toBe(true);
    expect(translationService.translateForRecipients).not.toHaveBeenCalled();
  });

  test("translated text: push body is the translation, every member still gets the message", async () => {
    const a = await openSocket(alice.id);
    const b = await openSocket(bob.id);
    const c = await openSocket(carol.id);
    await sendAndWait(a, { chatId: chat.id, content: "Hello", type: "text", tempId: "t4" });
    expect(pushBodies()).toEqual({ [bob.id]: "[TR] Hello", [carol.id]: "[DE] Hello" });
    await waitFor(() => b._events.some((e) => e.event === "message:new"), "bob message:new");
    await waitFor(() => c._events.some((e) => e.event === "message:new"), "carol message:new");
    expect(a._events.some((e) => e.event === "message:error")).toBe(false);
  });
});
