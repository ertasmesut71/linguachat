const http = require("http");
const path = require("path");
const WebSocket = require("ws");
const request = require("supertest");
const { buildApp, createMemoryStore } = require("../helpers/buildApp");
const { signAccessToken } = require("../../server/utils/jwt");

/**
 * Group admin actions go through /api/admin/:chatId/{promote,demote,mute,unmute}.
 * Admin mute is its own field (adminMuted): the member cannot send, and the
 * member's own notification mute (`muted`) is never touched.
 */

async function register(app, suffix) {
  const r = await request(app).post("/api/auth/register")
    .send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: `ga${suffix}@t.io`, password: "Pass1234!", displayName: `GA${suffix}` });
  if (r.status !== 201) throw new Error(`register failed: ${r.status}`);
  return { token: r.body.data.accessToken, userId: r.body.data.user.id };
}

describe("Group admin actions (HTTP)", () => {
  let app, store, owner, bob, carol, chat;
  const auth = (u) => ({ Authorization: `Bearer ${u.token}` });
  const admin = (u, action, target) => request(app).post(`/api/admin/${chat.id}/${action}`).set(auth(u)).send({ userId: target.userId });

  beforeEach(async () => {
    ({ app, store } = buildApp());
    owner = await register(app, "o");
    bob = await register(app, "b");
    carol = await register(app, "c");
    const r = await request(app).post("/api/chats/group").set(auth(owner))
      .send({ name: "Team", memberIds: [bob.userId, carol.userId] });
    expect(r.status).toBe(201);
    chat = r.body.data.chat;
  });

  test("promote then demote change the role", async () => {
    expect((await admin(owner, "promote", bob)).status).toBe(200);
    expect((await store.findChatMember(chat.id, bob.userId)).role).toBe("admin");
    // a promoted admin can act too
    expect((await admin(bob, "mute", carol)).status).toBe(200);
    expect((await admin(owner, "demote", bob)).status).toBe(200);
    expect((await store.findChatMember(chat.id, bob.userId)).role).toBe("member");
  });

  test("non-admin cannot promote, demote or mute (403)", async () => {
    expect((await admin(carol, "promote", bob)).status).toBe(403);
    expect((await admin(carol, "demote", bob)).status).toBe(403);
    expect((await admin(carol, "mute", bob)).status).toBe(403);
    expect((await store.findChatMember(chat.id, bob.userId)).role).toBe("member");
  });

  test("owner cannot be demoted or muted", async () => {
    await admin(owner, "promote", bob);
    expect((await admin(bob, "demote", owner)).status).toBe(400);
    expect((await admin(bob, "mute", owner)).status).toBe(400);
    expect((await store.findChatMember(chat.id, owner.userId)).adminMuted).toBe(false);
  });

  test("admin mute sets adminMuted only; the member's notification mute is untouched", async () => {
    await request(app).patch(`/api/chats/${chat.id}/my-settings`).set(auth(bob)).send({ muted: true }).expect(200);
    expect((await admin(owner, "mute", bob)).status).toBe(200);
    let m = await store.findChatMember(chat.id, bob.userId);
    expect(m.adminMuted).toBe(true);
    expect(m.muted).toBe(true);

    expect((await admin(owner, "unmute", bob)).status).toBe(200);
    m = await store.findChatMember(chat.id, bob.userId);
    expect(m.adminMuted).toBe(false);
    expect(m.muted).toBe(true); // still muted notifications, by bob's own choice
  });

  test("admin-muted member cannot send; after unmute they can", async () => {
    await admin(owner, "mute", carol);
    const blocked = await request(app).post(`/api/chats/${chat.id}/messages`).set(auth(carol)).send({ content: "hi" });
    expect(blocked.status).toBe(403);
    await admin(owner, "unmute", carol);
    const ok = await request(app).post(`/api/chats/${chat.id}/messages`).set(auth(carol)).send({ content: "hi" });
    expect(ok.status).toBe(201);
  });

  test("own notification mute does not block sending", async () => {
    await request(app).patch(`/api/chats/${chat.id}/my-settings`).set(auth(carol)).send({ muted: true }).expect(200);
    const r = await request(app).post(`/api/chats/${chat.id}/messages`).set(auth(carol)).send({ content: "hi" });
    expect(r.status).toBe(201);
  });

  test("chat list exposes adminMuted for each member (used by the UI)", async () => {
    await admin(owner, "mute", bob);
    const r = await request(app).get("/api/chats").set(auth(owner)).expect(200);
    const g = r.body.data.chats.find((c) => c.id === chat.id);
    const byUser = Object.fromEntries(g.members.map((m) => [m.userId, m]));
    expect(byUser[bob.userId].adminMuted).toBe(true);
    expect(byUser[carol.userId].adminMuted).toBe(false);
  });

  test("unknown target → 404", async () => {
    const r = await request(app).post(`/api/admin/${chat.id}/unmute`).set(auth(owner)).send({ userId: "00000000-0000-4000-8000-000000000000" });
    expect(r.status).toBe(404);
  });
});

describe("Admin mute on WebSocket send paths", () => {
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
    alice = await store.createUser({ email: "ma@t.io", passwordHash: "x", displayName: "Alice", primaryLang: "en" });
    bob = await store.createUser({ email: "mb@t.io", passwordHash: "x", displayName: "Bob", primaryLang: "en" });
    chat = await store.createChat({ type: "group", name: "G", createdBy: alice.id });
    await store.addChatMember({ chatId: chat.id, userId: alice.id, role: "owner" });
    await store.addChatMember({ chatId: chat.id, userId: bob.id });
    await store.updateChatMember(chat.id, bob.id, { adminMuted: true });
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

  test("text, voice and live voice are refused for an admin-muted member", async () => {
    const aliceSock = await openSocket(alice.id);
    const bobSock = await openSocket(bob.id);

    emit(bobSock, "message:send", { chatId: chat.id, content: "hi", tempId: "t1" });
    const e1 = await waitFor(() => bobSock._events.find((e) => e.event === "message:error" && e.payload.tempId === "t1"), "text error");
    expect(e1.payload.error).toMatch(/muted/i);

    emit(bobSock, "voice:send", { chatId: chat.id, audio: Buffer.from("x").toString("base64"), mimeType: "audio/webm", duration: 1, tempId: "v1" });
    const e2 = await waitFor(() => bobSock._events.find((e) => e.event === "message:error" && e.payload.tempId === "v1"), "voice error");
    expect(e2.payload.code).toBe("ADMIN_MUTED");

    emit(bobSock, "voice:live:start", { chatId: chat.id });
    const e3 = await waitFor(() => bobSock._events.find((e) => e.event === "voice:live:error"), "live error");
    expect(e3.payload.code).toBe("ADMIN_MUTED");

    await new Promise((r) => setTimeout(r, 100));
    expect(await store.listMessages(chat.id, { limit: 10 })).toHaveLength(0);
    expect(aliceSock._events.some((e) => e.event === "message:new" || e.event === "voice:live:started")).toBe(false);
  });
});
