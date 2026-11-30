const http = require("http");
const WebSocket = require("ws");
const path = require("path");
const { createMemoryStore } = require("../helpers/buildApp");
const { signAccessToken } = require("../../server/utils/jwt");

/**
 * Messages are marked "seen" only while the recipient has a visible connection.
 * An open socket alone is not enough: Android keeps it alive for a while after
 * the app is closed, which used to mark messages seen nobody had read.
 */
describe("Seen receipts follow page visibility", () => {
  let httpServer, wsAddress, store, alice, bob, chat;
  const sockets = [];

  beforeEach(async () => {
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
  });

  afterEach(async () => {
    while (sockets.length) sockets.pop().close();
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

  const emit = (ws, event, payload = {}) => ws.send(JSON.stringify({ event, payload }));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Events are dispatched in order; an unknown event's "error" reply proves the
  // synchronous part of everything sent before it has run.
  async function barrier(ws) {
    const n = ws._events.filter((e) => e.event === "error").length;
    emit(ws, "test:barrier");
    await waitFor(() => ws._events.filter((e) => e.event === "error").length > n, "barrier");
  }

  async function bobOpensChat(visible) {
    const bobSock = await openSocket(bob.id);
    if (visible !== undefined) emit(bobSock, "client:visibility", { visible });
    emit(bobSock, "chat:open", { chatId: chat.id });
    await barrier(bobSock);
    await sleep(50); // let chat:open's markAllSeen finish
    return bobSock;
  }

  async function aliceSends(aliceSock, bobSock, content) {
    const before = bobSock._events.filter((e) => e.event === "message:new").length;
    emit(aliceSock, "message:send", { chatId: chat.id, content, tempId: content });
    // Bob's message:new is sent after the seen check, so any status was already sent.
    await waitFor(() => bobSock._events.filter((e) => e.event === "message:new").length > before, "message:new");
    await sleep(50);
    const sent = aliceSock._events.find((e) => e.event === "message:sent" && e.payload.tempId === content);
    return sent.payload.message;
  }

  const seenFor = (aliceSock, messageId) =>
    aliceSock._events.some((e) => e.event === "message:status" && e.payload.status === "seen" && e.payload.messageId === messageId);
  const bulkSeen = (aliceSock) =>
    aliceSock._events.filter((e) => e.event === "message:status" && e.payload.bulk && e.payload.userId === bob.id).length;

  test("chat open on a visible page → message marked seen", async () => {
    const bobSock = await bobOpensChat(true);
    const aliceSock = await openSocket(alice.id);
    const msg = await aliceSends(aliceSock, bobSock, "m1");
    expect(seenFor(aliceSock, msg.id)).toBe(true);
  });

  test("client that never reports visibility (older build) → still marked seen", async () => {
    const bobSock = await bobOpensChat(undefined);
    const aliceSock = await openSocket(alice.id);
    const msg = await aliceSends(aliceSock, bobSock, "m1");
    expect(seenFor(aliceSock, msg.id)).toBe(true);
  });

  test("chat open but page hidden (app closed, socket still alive) → not seen", async () => {
    const bobSock = await bobOpensChat(true);
    emit(bobSock, "client:visibility", { visible: false });
    await barrier(bobSock);
    const aliceSock = await openSocket(alice.id);
    const msg = await aliceSends(aliceSock, bobSock, "m1");
    expect(seenFor(aliceSock, msg.id)).toBe(false);
  });

  test("hidden page sending message:seen is ignored; visible again → bulk seen", async () => {
    const bobSock = await bobOpensChat(false);
    const aliceSock = await openSocket(alice.id);
    await aliceSends(aliceSock, bobSock, "m1");
    emit(bobSock, "message:seen", { chatId: chat.id });
    await barrier(bobSock);
    await sleep(80);
    expect(bulkSeen(aliceSock)).toBe(0);

    emit(bobSock, "client:visibility", { visible: true });
    emit(bobSock, "message:seen", { chatId: chat.id });
    await waitFor(() => bulkSeen(aliceSock) > 0, "bulk seen after visible");
  });

  test("two devices: one hidden, one visible → seen", async () => {
    const bobPhone = await bobOpensChat(true);
    emit(bobPhone, "client:visibility", { visible: false });
    await barrier(bobPhone);
    const bobDesktop = await openSocket(bob.id);
    emit(bobDesktop, "client:visibility", { visible: true });
    await barrier(bobDesktop);
    const aliceSock = await openSocket(alice.id);
    const msg = await aliceSends(aliceSock, bobPhone, "m1");
    expect(seenFor(aliceSock, msg.id)).toBe(true);
  });

  test("all of the recipient's devices hidden → not seen", async () => {
    const bobPhone = await bobOpensChat(false);
    const bobDesktop = await openSocket(bob.id);
    emit(bobDesktop, "client:visibility", { visible: false });
    await barrier(bobDesktop);
    const aliceSock = await openSocket(alice.id);
    const msg = await aliceSends(aliceSock, bobPhone, "m1");
    expect(seenFor(aliceSock, msg.id)).toBe(false);
  });
});
