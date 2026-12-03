const http = require("http");
const path = require("path");
const WebSocket = require("ws");
const { createMemoryStore } = require("../helpers/buildApp");
const { signAccessToken } = require("../../server/utils/jwt");

/**
 * One-to-one call signalling over the real WebSocket server: ringing on every
 * callee device, accept / decline / cancel / hang-up, ring timeout → missed,
 * busy, guards (group, non-member, block, deleted, already in a call, rate
 * limit), reconnect grace, plus the `calls` row, the chat system message and
 * the missed-call push. Ring timeout 400 ms and grace 300 ms in these tests.
 */
describe("Calls (step 1: ring, accept, decline, missed)", () => {
  let httpServer, wsAddress, store, push, alice, bob, carol, chat;
  const sockets = [];
  const saved = {};

  beforeEach(async () => {
    for (const k of ["CALL_RING_TIMEOUT_MS", "CALL_RECONNECT_GRACE_MS"]) saved[k] = process.env[k];
    process.env.CALL_RING_TIMEOUT_MS = "400";
    process.env.CALL_RECONNECT_GRACE_MS = "300";
    jest.resetModules();
    store = createMemoryStore();
    jest.doMock(path.resolve(__dirname, "../../server/db/store.js"), () => store, { virtual: false });
    const { createSocketServer } = require("../../server/ws/socketServer");
    push = require("../../server/utils/push");
    jest.spyOn(push, "sendPushToUser").mockResolvedValue({ sent: 1 });
    jest.spyOn(console, "error").mockImplementation(() => {});
    httpServer = http.createServer();
    createSocketServer(httpServer);
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    wsAddress = `ws://127.0.0.1:${httpServer.address().port}/ws`;
    alice = await store.createUser({ email: "ca@t.io", passwordHash: "x", displayName: "Alice", primaryLang: "en" });
    bob = await store.createUser({ email: "cb@t.io", passwordHash: "x", displayName: "Bob", primaryLang: "tr" });
    carol = await store.createUser({ email: "cc@t.io", passwordHash: "x", displayName: "Carol", primaryLang: "de" });
    chat = await store.createChat({ type: "direct", createdBy: alice.id });
    await store.addChatMember({ chatId: chat.id, userId: alice.id });
    await store.addChatMember({ chatId: chat.id, userId: bob.id });
  });

  afterEach(async () => {
    while (sockets.length) sockets.pop().close();
    jest.restoreAllMocks();
    for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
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
        setTimeout(poll, 15);
      })();
    });
  }
  const emit = (ws, event, payload = {}) => ws.send(JSON.stringify({ event, payload }));
  const got = (ws, event) => ws._events.find((e) => e.event === event);
  const waitEvent = (ws, event, label = event) => waitFor(() => got(ws, event), label);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const callRows = () => [...store._raw.calls.values()];
  const callMessages = () => [...store._raw.messages.values()].filter((m) => m.type === "system" && m.metadata?.call);
  const pushes = () => push.sendPushToUser.mock.calls.map(([uid, p]) => ({ uid, title: p.title, body: p.body, chatId: p.chatId }));

  async function ring({ calleeDevices = 1 } = {}) {
    const a = await openSocket(alice.id);
    const bs = [];
    for (let i = 0; i < calleeDevices; i++) bs.push(await openSocket(bob.id));
    emit(a, "call:start", { chatId: chat.id, clientRef: "r1" });
    const ringing = await waitEvent(a, "call:ringing");
    for (const b of bs) await waitEvent(b, "call:incoming");
    return { a, bs, callId: ringing.payload.callId };
  }

  test("start: every callee device rings, caller hears ringing, row is 'ringing', incoming push", async () => {
    const { a, bs, callId } = await ring({ calleeDevices: 2 });
    expect(got(a, "call:ringing").payload).toMatchObject({ callId, chatId: chat.id, clientRef: "r1" });
    for (const b of bs) expect(got(b, "call:incoming").payload).toMatchObject({ callId, chatId: chat.id, caller: { id: alice.id, displayName: "Alice" } });
    expect(callRows()).toEqual([expect.objectContaining({ id: callId, status: "ringing", callerId: alice.id, calleeId: bob.id })]);
    expect(pushes()).toEqual([{ uid: bob.id, title: "📞 Gelen arama", body: "Alice", chatId: chat.id }]);
  });

  test("accept on one device: caller connected, other devices stop ringing; hang-up logs duration", async () => {
    const { a, bs: [b1, b2], callId } = await ring({ calleeDevices: 2 });
    emit(b1, "call:accept", { callId });
    await waitEvent(a, "call:accepted");
    await waitEvent(b1, "call:accepted");
    await waitEvent(b2, "call:answered-elsewhere");
    expect(got(b2, "call:accepted")).toBeUndefined();
    expect(callRows()[0]).toMatchObject({ status: "answered" });
    expect(callRows()[0].answeredAt).toBeTruthy();

    await sleep(1100);
    emit(a, "call:end", { callId });
    const ended = await waitEvent(b1, "call:ended");
    expect(ended.payload).toMatchObject({ callId, status: "answered", reason: "hangup" });
    expect(ended.payload.duration).toBeGreaterThanOrEqual(1);
    await waitEvent(a, "call:ended");
    expect(callRows()[0]).toMatchObject({ status: "answered", endReason: "hangup" });
    await waitFor(() => callMessages().length === 1, "call message");
    expect(callMessages()[0].content).toMatch(/^📞 Sesli arama · 0:0[1-9]$/);
    await waitFor(() => b1._events.some((e) => e.event === "message:new" && e.payload.message.metadata?.call?.id === callId), "message:new");
  });

  test("decline: caller told, every callee device stops, 'Reddedilen arama' message, no missed push", async () => {
    const { a, bs: [b1, b2], callId } = await ring({ calleeDevices: 2 });
    emit(b2, "call:decline", { callId });
    expect((await waitEvent(a, "call:ended")).payload).toMatchObject({ callId, status: "declined", reason: "declined" });
    await waitEvent(b1, "call:ended");
    expect(callRows()[0]).toMatchObject({ status: "declined", endReason: "declined" });
    await waitFor(() => callMessages().length === 1, "call message");
    expect(callMessages()[0].content).toBe("📞 Reddedilen arama");
    expect(pushes().map((p) => p.title)).toEqual(["📞 Gelen arama"]);
  });

  test("caller cancels while ringing → missed call for the callee: message + push", async () => {
    const { a, bs: [b], callId } = await ring();
    emit(a, "call:end", { callId });
    expect((await waitEvent(b, "call:ended")).payload).toMatchObject({ status: "missed", reason: "cancelled" });
    await waitFor(() => callMessages().length === 1, "call message");
    expect(callMessages()[0]).toMatchObject({ content: "📞 Cevapsız arama", senderId: alice.id, chatId: chat.id });
    await waitFor(() => pushes().some((p) => p.title === "📞 Cevapsız arama"), "missed push");
    expect(pushes().find((p) => p.title === "📞 Cevapsız arama")).toEqual({ uid: bob.id, title: "📞 Cevapsız arama", body: "Alice", chatId: chat.id });
  });

  test("nobody answers → missed after the ring timeout", async () => {
    const { a, bs: [b], callId } = await ring();
    const ended = await waitFor(() => got(a, "call:ended"), "timeout", 2000);
    expect(ended.payload).toMatchObject({ callId, status: "missed", reason: "no_answer" });
    await waitEvent(b, "call:ended");
    expect(callRows()[0]).toMatchObject({ status: "missed", endReason: "no_answer" });
    await waitFor(() => callMessages().length === 1 && pushes().some((p) => p.title === "📞 Cevapsız arama"), "missed message + push");
  });

  test("callee already in a call → caller gets busy; callee gets a missed call", async () => {
    await ring();
    const chat2 = await store.createChat({ type: "direct", createdBy: carol.id });
    await store.addChatMember({ chatId: chat2.id, userId: carol.id });
    await store.addChatMember({ chatId: chat2.id, userId: bob.id });
    const c = await openSocket(carol.id);
    emit(c, "call:start", { chatId: chat2.id, clientRef: "c1" });
    expect((await waitEvent(c, "call:busy")).payload).toMatchObject({ chatId: chat2.id, clientRef: "c1" });
    await waitFor(() => callRows().some((r) => r.chatId === chat2.id && r.status === "missed" && r.endReason === "busy"), "busy row");
    await waitFor(() => callMessages().some((m) => m.chatId === chat2.id && m.content === "📞 Cevapsız arama"), "busy message");
  });

  test("guards: group chat, non-member, blocked, deleted callee, caller already in a call", async () => {
    const group = await store.createChat({ type: "group", name: "G", createdBy: alice.id });
    await store.addChatMember({ chatId: group.id, userId: alice.id });
    await store.addChatMember({ chatId: group.id, userId: bob.id });
    const a = await openSocket(alice.id);
    const c = await openSocket(carol.id);
    const errorFor = async (ws, payload) => {
      const n = ws._events.filter((e) => e.event === "call:error").length;
      emit(ws, "call:start", payload);
      return (await waitFor(() => ws._events.filter((e) => e.event === "call:error")[n], "call:error")).payload.code;
    };
    expect(await errorFor(a, { chatId: group.id })).toBe("NOT_DIRECT");
    expect(await errorFor(c, { chatId: chat.id })).toBe("FORBIDDEN");
    await store.blockUser(bob.id, alice.id);
    expect(await errorFor(a, { chatId: chat.id })).toBe("USER_BLOCKED");
    await store.unblockUser(bob.id, alice.id);
    await store.updateUser(bob.id, { deletedAt: new Date().toISOString() });
    expect(await errorFor(a, { chatId: chat.id })).toBe("USER_DELETED");
    await store.updateUser(bob.id, { deletedAt: null });
    emit(a, "call:start", { chatId: chat.id });
    await waitEvent(a, "call:ringing");
    expect(await errorFor(a, { chatId: chat.id })).toBe("ALREADY_IN_CALL");
    expect(callRows()).toHaveLength(1);
  });

  test("more than 5 starts a minute → RATE_LIMITED", async () => {
    const a = await openSocket(alice.id);
    for (let i = 0; i < 5; i++) {
      emit(a, "call:start", { chatId: chat.id, clientRef: `s${i}` });
      const r = await waitFor(() => a._events.find((e) => e.event === "call:ringing" && e.payload.clientRef === `s${i}`), `ringing ${i}`);
      emit(a, "call:end", { callId: r.payload.callId });
      await waitFor(() => a._events.filter((e) => e.event === "call:ended").length === i + 1, `ended ${i}`);
    }
    emit(a, "call:start", { chatId: chat.id, clientRef: "s5" });
    expect((await waitEvent(a, "call:error")).payload).toMatchObject({ code: "RATE_LIMITED", clientRef: "s5" });
  });

  test("only the callee can accept, only while ringing; unknown call → NOT_FOUND", async () => {
    const { a, bs: [b], callId } = await ring();
    emit(a, "call:accept", { callId });
    expect((await waitEvent(a, "call:error")).payload.code).toBe("NOT_RINGING");
    const c = await openSocket(carol.id);
    emit(c, "call:accept", { callId });
    expect((await waitEvent(c, "call:error")).payload.code).toBe("NOT_FOUND");
    emit(b, "call:accept", { callId });
    await waitEvent(b, "call:accepted");
    emit(b, "call:accept", { callId });
    await waitFor(() => b._events.some((e) => e.event === "call:error" && e.payload.code === "NOT_RINGING"), "second accept rejected");
  });

  test("an incoming call brings the chat back to the callee's list (same unhide as a new message)", async () => {
    const unhide = jest.spyOn(store, "unhideChatForUser");
    await store.updateChatMember(chat.id, bob.id, { hiddenAt: new Date().toISOString() });
    const { bs: [b] } = await ring();
    await waitFor(() => b._events.some((e) => e.event === "chat:updated" && e.payload.chatId === chat.id), "chat:updated");
    expect(unhide).toHaveBeenCalledWith(chat.id, bob.id);
    expect((await store.findChatMember(chat.id, bob.id)).hiddenAt).toBeNull();
  });

  test("archived chat: the call rings and can be accepted, the chat stays archived", async () => {
    const t = new Date().toISOString();
    await store.updateChatMember(chat.id, bob.id, { archivedAt: t });
    const { a, bs: [b], callId } = await ring();
    expect(got(b, "call:incoming").payload).toMatchObject({ callId, chatId: chat.id });
    emit(b, "call:accept", { callId });
    await waitEvent(a, "call:accepted");
    await waitEvent(b, "call:accepted");
    emit(b, "call:end", { callId });
    await waitEvent(a, "call:ended");
    await waitFor(() => callMessages().length === 1, "call log message");
    expect((await store.findChatMember(chat.id, bob.id)).archivedAt).toBe(t);
  });

  test("a callee device that connects while the call is ringing (opened from the push) rings too", async () => {
    const { callId } = await ring();
    await sleep(100);
    const late = await openSocket(bob.id);
    const incoming = await waitEvent(late, "call:incoming");
    expect(incoming.payload).toMatchObject({ callId, chatId: chat.id, caller: { id: alice.id } });
    expect(incoming.payload.ringTimeoutMs).toBeLessThan(400);
    emit(late, "call:accept", { callId });
    await waitEvent(late, "call:accepted");
    // the caller's own new devices are not rung
    const aliceOther = await openSocket(alice.id);
    await sleep(100);
    expect(got(aliceOther, "call:incoming")).toBeUndefined();
  });

  test("active call: a dropped socket that rejoins in time keeps the call; one that doesn't ends it", async () => {
    const { a, bs: [b], callId } = await ring();
    emit(b, "call:accept", { callId });
    await waitEvent(a, "call:accepted");

    a.close();
    await sleep(100);
    const a2 = await openSocket(alice.id);
    emit(a2, "call:rejoin", { callId });
    expect((await waitEvent(a2, "call:state")).payload).toMatchObject({ callId, status: "active", role: "caller" });
    await sleep(450);
    expect(got(b, "call:ended")).toBeUndefined();

    b.close();
    const ended = await waitFor(() => got(a2, "call:ended"), "ended after grace", 2000);
    expect(ended.payload).toMatchObject({ callId, status: "answered", reason: "disconnected" });
  });
});
