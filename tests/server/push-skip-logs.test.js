const http = require("http");
const WebSocket = require("ws");
const path = require("path");
const { createMemoryStore } = require("../helpers/buildApp");
const { signAccessToken } = require("../../server/utils/jwt");

/**
 * Push diagnostic logs from the real WebSocket send path:
 * a muted chat → "skipped: muted", otherwise the push is attempted even when the
 * recipient has an open socket ("skipped: no subscription" here, because the
 * recipient never subscribed). Only the 8-char user id
 * prefix appears — never the message content.
 */
describe("Push skip logs on WebSocket message send", () => {
  let httpServer, wsAddress, store, alice, bob, chat, logSpy;
  const saved = {};

  async function setupServer() {
    jest.resetModules();
    store = createMemoryStore();
    jest.doMock(path.resolve(__dirname, "../../server/db/store.js"), () => store, { virtual: false });
    const { createSocketServer } = require("../../server/ws/socketServer");
    httpServer = http.createServer();
    createSocketServer(httpServer);
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    wsAddress = `ws://127.0.0.1:${httpServer.address().port}/ws`;
    alice = await store.createUser({ email: "a@t.io", passwordHash: "x", displayName: "Alice", primaryLang: "en" });
    bob = await store.createUser({ email: "b@t.io", passwordHash: "x", displayName: "Bob", primaryLang: "en" });
    chat = await store.createChat({ type: "direct", createdBy: alice.id });
    await store.addChatMember({ chatId: chat.id, userId: alice.id, receiveLang: "en", autoTranslate: true });
    await store.addChatMember({ chatId: chat.id, userId: bob.id, receiveLang: "en", autoTranslate: true });
  }

  function openSocket(userId) {
    const token = signAccessToken({ id: userId, role: "user" });
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${wsAddress}?token=${encodeURIComponent(token)}`);
      ws._events = [];
      ws.on("message", (raw) => { try { ws._events.push(JSON.parse(raw.toString())); } catch {} });
      ws.on("open", () => resolve(ws));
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

  const pushLines = () => logSpy.mock.calls.map((c) => c.join(" ")).filter((l) => l.startsWith("[push]"));

  async function sendFromAlice(content) {
    const aliceSock = await openSocket(alice.id);
    aliceSock.send(JSON.stringify({ event: "message:send", payload: { chatId: chat.id, content, tempId: "t1" } }));
    await waitFor(() => aliceSock._events.find((e) => e.event === "message:sent"), "message:sent");
    return aliceSock;
  }

  beforeEach(() => {
    for (const k of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"]) saved[k] = process.env[k];
    process.env.VAPID_PUBLIC_KEY = "BKpub_xxxx";
    process.env.VAPID_PRIVATE_KEY = "priv_yyyy";
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    logSpy.mockRestore();
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
    if (httpServer && httpServer.listening) await new Promise((r) => httpServer.close(() => r()));
  });

  test("recipient with an open socket still gets a push attempt (no 'connected' skip)", async () => {
    await setupServer();
    const bobSock = await openSocket(bob.id);
    const aliceSock = await sendFromAlice("secret hello");
    const line = `[push] skipped: no subscription user=${bob.id.slice(0, 8)}`;
    await waitFor(() => pushLines().includes(line), line);
    expect(pushLines().some((l) => l.includes("skipped: connected"))).toBe(false);
    expect(pushLines().join("\n")).not.toContain("secret hello");
    aliceSock.close(); bobSock.close();
  });

  test("muted chat with an open socket → skipped: muted, sender never pushed", async () => {
    await setupServer();
    await store.updateChatMember(chat.id, bob.id, { muted: true });
    const bobSock = await openSocket(bob.id);
    const aliceSock = await sendFromAlice("secret hello");
    const line = `[push] skipped: muted user=${bob.id.slice(0, 8)}`;
    await waitFor(() => pushLines().includes(line), line);
    expect(pushLines().some((l) => l.includes(`user=${alice.id.slice(0, 8)}`))).toBe(false);
    aliceSock.close(); bobSock.close();
  });

  test("muted chat, recipient offline → skipped: muted", async () => {
    await setupServer();
    await store.updateChatMember(chat.id, bob.id, { muted: true });
    const aliceSock = await sendFromAlice("secret hello");
    const line = `[push] skipped: muted user=${bob.id.slice(0, 8)}`;
    await waitFor(() => pushLines().includes(line), line);
    aliceSock.close();
  });

  test("offline, not muted, no subscription → skipped: no subscription", async () => {
    await setupServer();
    const aliceSock = await sendFromAlice("secret hello");
    const line = `[push] skipped: no subscription user=${bob.id.slice(0, 8)}`;
    await waitFor(() => pushLines().includes(line), line);
    expect(pushLines().join("\n")).not.toContain("secret hello");
    aliceSock.close();
  });
});
