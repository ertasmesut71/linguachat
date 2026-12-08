const http = require("http");
const path = require("path");
const WebSocket = require("ws");
const request = require("supertest");
const { buildApp, createMemoryStore } = require("../helpers/buildApp");
const { signAccessToken } = require("../../server/utils/jwt");

/**
 * Chat membership is enforced on voice messages, live voice, message
 * translation and smart replies: a user outside the chat gets 403
 * (HTTP) or a FORBIDDEN error event (WebSocket), and nothing is stored
 * or relayed.
 */

async function register(app, suffix) {
  const r = await request(app).post("/api/auth/register")
    .send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: `mem${suffix}@t.io`, password: "Pass1234!", displayName: `Mem${suffix}` });
  if (r.status !== 201) throw new Error(`register failed: ${r.status}`);
  return { token: r.body.data.accessToken, userId: r.body.data.user.id };
}

describe("Membership — HTTP translation and smart replies", () => {
  let app, store, alice, bob, eve, chat, msg;

  beforeEach(async () => {
    ({ app, store } = buildApp());
    alice = await register(app, "a");
    bob = await register(app, "b");
    eve = await register(app, "e");
    await store.updateUser(eve.userId, { subscriptionStatus: "active" });
    await store.updateUser(alice.userId, { subscriptionStatus: "active" });
    const c = await request(app).post("/api/chats/direct").set("Authorization", `Bearer ${alice.token}`).send({ otherUserId: bob.userId });
    chat = c.body.data.chat;
    const m = await request(app).post(`/api/chats/${chat.id}/messages`).set("Authorization", `Bearer ${alice.token}`).send({ content: "secret plan" });
    msg = m.body.data.message;
  });

  test("POST /api/translate/message/:id — non-member 403, nothing stored", async () => {
    const r = await request(app).post(`/api/translate/message/${msg.id}`)
      .set("Authorization", `Bearer ${eve.token}`).send({ targetLang: "tr" });
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toContain("secret plan");
    expect(await store.getMessageTranslations(msg.id)).toHaveLength(0);
  });

  test("POST /api/translate/message/:id — member still gets a translation", async () => {
    const r = await request(app).post(`/api/translate/message/${msg.id}`)
      .set("Authorization", `Bearer ${bob.token}`).send({ targetLang: "tr" });
    expect(r.status).toBe(200);
    expect(r.body.data.translation).toBeTruthy();
  });

  test("GET /api/translate/message/:id — non-member 403", async () => {
    await request(app).post(`/api/translate/message/${msg.id}`).set("Authorization", `Bearer ${bob.token}`).send({ targetLang: "tr" });
    const r = await request(app).get(`/api/translate/message/${msg.id}`).set("Authorization", `Bearer ${eve.token}`);
    expect(r.status).toBe(403);
    const ok = await request(app).get(`/api/translate/message/${msg.id}`).set("Authorization", `Bearer ${bob.token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.translations.length).toBeGreaterThan(0);
  });

  test("unknown message id → 200 with null (unchanged)", async () => {
    const r = await request(app).post("/api/translate/message/00000000-0000-4000-8000-000000000000")
      .set("Authorization", `Bearer ${eve.token}`).send({ targetLang: "tr" });
    expect(r.status).toBe(200);
    expect(r.body.data.translation).toBeNull();
  });

  test("GET /api/ai/chats/:id/smart-replies — premium non-member 403, member 200", async () => {
    const r = await request(app).get(`/api/ai/chats/${chat.id}/smart-replies`).set("Authorization", `Bearer ${eve.token}`);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toContain("secret plan");
    const ok = await request(app).get(`/api/ai/chats/${chat.id}/smart-replies`).set("Authorization", `Bearer ${alice.token}`);
    expect(ok.status).toBe(200);
    expect(Array.isArray(ok.body.data.replies)).toBe(true);
  });

  test("GET /api/ai/chats/:id/summary — non-member 403 (was 500)", async () => {
    const r = await request(app).get(`/api/ai/chats/${chat.id}/summary`).set("Authorization", `Bearer ${eve.token}`);
    expect(r.status).toBe(403);
  });
});

describe("Membership — WebSocket voice and live voice", () => {
  let httpServer, wsAddress, store, alice, bob, eve, chat;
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
    alice = await store.createUser({ email: "wa@t.io", passwordHash: "x", displayName: "Alice", primaryLang: "en" });
    bob = await store.createUser({ email: "wb@t.io", passwordHash: "x", displayName: "Bob", primaryLang: "en" });
    eve = await store.createUser({ email: "we@t.io", passwordHash: "x", displayName: "Eve", primaryLang: "en" });
    chat = await store.createChat({ type: "group", name: "G", createdBy: alice.id });
    await store.addChatMember({ chatId: chat.id, userId: alice.id, role: "owner" });
    await store.addChatMember({ chatId: chat.id, userId: bob.id });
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
  const has = (ws, event) => ws._events.some((e) => e.event === event);

  test("voice:send from a non-member → FORBIDDEN, no message stored", async () => {
    const bobSock = await openSocket(bob.id);
    const eveSock = await openSocket(eve.id);
    emit(eveSock, "voice:send", { chatId: chat.id, audio: Buffer.from("fake").toString("base64"), mimeType: "audio/webm", duration: 1, tempId: "v1" });
    const err = await waitFor(() => eveSock._events.find((e) => e.event === "message:error"), "message:error");
    expect(err.payload).toMatchObject({ tempId: "v1", code: "FORBIDDEN", status: 403 });
    await sleep(100);
    expect(await store.listMessages(chat.id, { limit: 10 })).toHaveLength(0);
    expect(has(bobSock, "message:new")).toBe(false);
  });

  test("voice:live:start from a non-member → error, nothing broadcast; member → ready", async () => {
    const bobSock = await openSocket(bob.id);
    const eveSock = await openSocket(eve.id);
    emit(eveSock, "voice:live:start", { chatId: chat.id });
    const err = await waitFor(() => eveSock._events.find((e) => e.event === "voice:live:error"), "voice:live:error");
    expect(err.payload).toMatchObject({ chatId: chat.id, code: "FORBIDDEN", status: 403 });

    emit(eveSock, "voice:live:chunk", { transcript: "eavesdrop", isFinal: true });
    emit(eveSock, "voice:live:stop", { chatId: chat.id });
    await sleep(150);
    expect(has(bobSock, "voice:live:started")).toBe(false);
    expect(has(bobSock, "voice:live:subtitle")).toBe(false);
    expect(has(bobSock, "voice:live:stopped")).toBe(false);

    const aliceSock = await openSocket(alice.id);
    emit(aliceSock, "voice:live:start", { chatId: chat.id });
    await waitFor(() => has(aliceSock, "voice:live:ready"), "voice:live:ready");
    await waitFor(() => has(bobSock, "voice:live:started"), "voice:live:started");
  });

  test("removed from the chat mid-session → chunks and stop are not relayed", async () => {
    const aliceSock = await openSocket(alice.id);
    const bobSock = await openSocket(bob.id);
    emit(bobSock, "voice:live:start", { chatId: chat.id });
    await waitFor(() => has(bobSock, "voice:live:ready"), "voice:live:ready");
    emit(bobSock, "voice:live:chunk", { transcript: "hello", isFinal: true });
    await waitFor(() => has(aliceSock, "voice:live:subtitle"), "first subtitle");

    await store.removeChatMember(chat.id, bob.id);
    const before = aliceSock._events.filter((e) => e.event === "voice:live:subtitle").length;
    emit(bobSock, "voice:live:chunk", { transcript: "after removal", isFinal: true });
    await waitFor(() => bobSock._events.find((e) => e.event === "voice:live:error"), "voice:live:error");
    emit(bobSock, "voice:live:stop", { chatId: chat.id });
    await sleep(150);
    expect(aliceSock._events.filter((e) => e.event === "voice:live:subtitle").length).toBe(before);
    expect(has(aliceSock, "voice:live:stopped")).toBe(false);
  });
});
