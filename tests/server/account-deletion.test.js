const fs = require("fs");
const http = require("http");
const path = require("path");
const WebSocket = require("ws");
const request = require("supertest");
const { buildApp, createMemoryStore } = require("../helpers/buildApp");

/**
 * Account deletion (KVKK) — WhatsApp model: the account is anonymized, its
 * messages stay as "Silinmiş kullanıcı".
 *
 *   POST /api/users/me/delete/otp   SMS-only accounts: code to the user's own phone
 *   POST /api/users/me/delete       { password } | { otpCode }, plus { confirm: true }
 */

const ROOT = path.resolve(__dirname, "../..");
const DELETED_NAME = "Silinmiş kullanıcı";

async function register(app, body) {
  const res = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, password: "verysecure123", primaryLang: "en", ...body });
  expect(res.status).toBe(201);
  return { token: res.body.data.accessToken, user: res.body.data.user, cookie: res.headers["set-cookie"] };
}

async function registerSms(app, phone, displayName) {
  const code = (await request(app).post("/api/auth/otp/request").send({ phone, purpose: "signup" })).body.data.dev.code;
  const res = await request(app).post("/api/auth/otp/verify").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, phone, code, purpose: "signup", displayName });
  expect(res.status).toBe(201);
  return { token: res.body.data.accessToken, user: res.body.data.user };
}

const auth = (t) => ({ Authorization: `Bearer ${t}` });

function deleteWithPassword(app, token, password = "verysecure123") {
  return request(app).post("/api/users/me/delete").set(auth(token)).send({ password, confirm: true });
}

describe("Account deletion — re-authentication", () => {
  let app, store;
  beforeEach(() => { ({ app, store } = buildApp()); });

  test("password account: missing confirm / missing password / wrong password are refused and nothing changes", async () => {
    const a = await register(app, { email: "a@del.io", displayName: "Alice" });

    const noConfirm = await request(app).post("/api/users/me/delete").set(auth(a.token)).send({ password: "verysecure123" });
    expect(noConfirm.status).toBe(400);
    const noPassword = await request(app).post("/api/users/me/delete").set(auth(a.token)).send({ confirm: true });
    expect(noPassword.status).toBe(400);
    const wrong = await deleteWithPassword(app, a.token, "wrong-password");
    expect(wrong.status).toBe(403);

    const u = store._raw.users.get(a.user.id);
    expect(u.deletedAt).toBeNull();
    expect(u.email).toBe("a@del.io");
    expect(u.displayName).toBe("Alice");
  });

  test("password account: /me/delete/otp is refused (password is the confirmation)", async () => {
    const a = await register(app, { phoneNumber: "+90 555 410 0001", displayName: "PwPhone" });
    const res = await request(app).post("/api/users/me/delete/otp").set(auth(a.token));
    expect(res.status).toBe(400);
  });

  test("own profile reports hasPassword; other users never see it", async () => {
    const a = await register(app, { email: "a@del.io", displayName: "Alice" });
    const s = await registerSms(app, "+90 555 410 0002", "Sms");
    expect(a.user.hasPassword).toBe(true);
    expect(s.user.hasPassword).toBe(false);
    const other = await request(app).get(`/api/users/${s.user.id}`).set(auth(a.token));
    expect(other.body.data.user).not.toHaveProperty("hasPassword");
  });

  test("SMS-only account: code goes to own phone; wrong code 400; right code deletes", async () => {
    const s = await registerSms(app, "+90 555 410 0003", "Sms User");
    const sent = await request(app).post("/api/users/me/delete/otp").set(auth(s.token));
    expect(sent.status).toBe(200);
    expect(sent.body.data).not.toHaveProperty("phone");
    const code = sent.body.data.dev.code;
    expect(store._raw.otpCodes.some((o) => o.phone === "905554100003" && o.purpose === "delete_account")).toBe(true);

    const wrong = await request(app).post("/api/users/me/delete").set(auth(s.token)).send({ otpCode: code === "000000" ? "111111" : "000000", confirm: true });
    expect(wrong.status).toBe(400);
    expect(store._raw.users.get(s.user.id).deletedAt).toBeNull();

    const ok = await request(app).post("/api/users/me/delete").set(auth(s.token)).send({ otpCode: code, confirm: true });
    expect(ok.status).toBe(200);
    expect(store._raw.users.get(s.user.id).deletedAt).toBeTruthy();
  });

  test("public /auth/otp/request does not accept the delete_account purpose", async () => {
    const res = await request(app).post("/api/auth/otp/request").send({ phone: "+90 555 410 0004", purpose: "delete_account" });
    expect(res.status).toBe(400);
  });
});

describe("Account deletion — what is anonymized, removed and kept", () => {
  let app, store, a, b, direct, msgA, msgB;

  beforeEach(async () => {
    ({ app, store } = buildApp());
    a = await register(app, { email: "a@del.io", phoneNumber: "+90 555 420 0001", displayName: "Alice" });
    b = await register(app, { email: "b@del.io", displayName: "Bob" });
    direct = (await request(app).post("/api/chats/direct").set(auth(a.token)).send({ otherUserId: b.user.id })).body.data.chat;
    msgA = (await request(app).post(`/api/chats/${direct.id}/messages`).set(auth(a.token)).send({ content: "merhaba", type: "text" })).body.data.message;
    msgB = (await request(app).post(`/api/chats/${direct.id}/messages`).set(auth(b.token)).send({ content: "selam", type: "text" })).body.data.message;
    await store.updateUser(a.user.id, { avatarUrl: "/api/media/avatar-file-1", bio: "Merhaba dünya", subscriptionStatus: "active" });
  });

  test("user row is anonymized; KVKK consent kept; deletedAt set", async () => {
    const res = await deleteWithPassword(app, a.token);
    expect(res.status).toBe(200);
    expect(res.body.data.deleted).toBe(true);

    const u = store._raw.users.get(a.user.id);
    expect(u).toMatchObject({ displayName: DELETED_NAME, email: null, phoneNumber: null, passwordHash: null, avatarUrl: null, bio: "", subscriptionStatus: null, status: "offline" });
    expect(u.deletedAt).toBeTruthy();
    expect(u.kvkkAcceptedAt).toBeTruthy();
    expect(u.kvkkVersion).toBeTruthy();
  });

  test("personal records are removed; messages, direct chat and reports stay", async () => {
    const id = a.user.id;
    await store.upsertPushSubscription({ userId: id, endpoint: "https://push.example/a", p256dh: "k", auth: "x" });
    const list = await store.createChatList(id, "Work");
    await store.addChatToList(list.id, direct.id);
    await store.blockUser(id, b.user.id);
    await store.blockUser(b.user.id, id);
    await store.hideMessageForUser(msgB.id, id);
    await store.starMessage(msgB.id, id);
    await store.createPasswordResetToken({ userId: id, tokenHash: "h1", expiresAt: new Date(Date.now() + 60000).toISOString() });
    await store.createOtp("905554200001", "123456", "verify", new Date(Date.now() + 60000).toISOString());
    await store.createReport(b.user.id, id, "spam");
    const pairing = await store.createPairingToken({ code: "PAIR1234", nonceHash: "n", expiresAt: new Date(Date.now() + 60000).toISOString() });
    await store.approvePairingToken(pairing.code, id);

    expect((await deleteWithPassword(app, a.token)).status).toBe(200);

    const raw = store._raw;
    expect([...raw.refreshTokens.values()].some((t) => t.userId === id)).toBe(false);
    expect([...raw.passwordResetTokens.values()].some((t) => t.userId === id)).toBe(false);
    expect([...raw.pushSubscriptions.values()].some((s) => s.userId === id)).toBe(false);
    expect([...raw.pairingTokens.values()].some((p) => p.approvedUserId === id)).toBe(false);
    expect([...raw.blockedUsers.values()].some((x) => x.blockerId === id || x.blockedId === id)).toBe(false);
    expect([...raw.chatLists.values()].some((l) => l.userId === id)).toBe(false);
    expect([...raw.chatListMembers.values()].some((m) => m.listId === list.id)).toBe(false);
    expect([...raw.hiddenMessages].some((k) => k.endsWith(`:${id}`))).toBe(false);
    expect([...raw.starredMessages].some((k) => k.endsWith(`:${id}`))).toBe(false);
    expect(raw.otpCodes.some((o) => o.phone === "905554200001")).toBe(false);

    // kept
    expect(raw.messages.has(msgA.id)).toBe(true);
    expect(raw.messages.has(msgB.id)).toBe(true);
    expect(raw.chats.has(direct.id)).toBe(true);
    expect(raw.chatMembers.has(`${direct.id}:${id}`)).toBe(true);
    expect(raw.reports.some((r) => r.reportedId === id)).toBe(true);
  });

  test("the other side sees 'Silinmiş kullanıcı' in the chat list and as message sender", async () => {
    expect((await deleteWithPassword(app, a.token)).status).toBe(200);

    const chats = (await request(app).get("/api/chats").set(auth(b.token))).body.data.chats;
    const c = chats.find((x) => x.id === direct.id);
    const m = c.members.find((x) => x.userId === a.user.id);
    expect(m.user.displayName).toBe(DELETED_NAME);
    expect(m.user.avatarUrl).toBeNull();
    expect(m.user.deletedAt).toBeTruthy();

    const msgs = (await request(app).get(`/api/chats/${direct.id}/messages`).set(auth(b.token))).body.data.messages;
    const fromA = msgs.find((x) => x.id === msgA.id);
    expect(fromA.content).toBe("merhaba");
    expect(fromA.sender.displayName).toBe(DELETED_NAME);
    expect(fromA.sender).not.toHaveProperty("email");
  });

  test("own avatar file (and thumb) is deleted after commit; an external avatar URL is not touched", async () => {
    const mediaService = require("../../server/modules/media/media.service");
    const spy = jest.spyOn(mediaService, "delete").mockResolvedValue();
    expect((await deleteWithPassword(app, a.token)).status).toBe(200);
    expect(spy.mock.calls.map((c) => c[0])).toEqual(["avatar-file-1", "avatar-file-1_thumb"]);

    spy.mockClear();
    await store.updateUser(b.user.id, { avatarUrl: "https://example.com/b.png" });
    expect((await deleteWithPassword(app, b.token)).status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test("publishes ws:force-logout for the user and ws:profile-updated with the anonymized profile", async () => {
    const pubsub = require("../../server/utils/pubsub");
    const seen = [];
    pubsub.subscribe("ws:force-logout", (m) => seen.push(["logout", m]));
    pubsub.subscribe("ws:profile-updated", (m) => seen.push(["profile", m]));
    expect((await deleteWithPassword(app, a.token)).status).toBe(200);
    expect(seen).toContainEqual(["logout", expect.objectContaining({ userId: a.user.id })]);
    expect(seen).toContainEqual(["profile", expect.objectContaining({ userId: a.user.id, displayName: DELETED_NAME, avatarUrl: null })]);
  });

  test("a failure inside the store transaction leaves everything unchanged (no avatar delete, no logout event)", async () => {
    const mediaService = require("../../server/modules/media/media.service");
    const pubsub = require("../../server/utils/pubsub");
    const delSpy = jest.spyOn(mediaService, "delete").mockResolvedValue();
    const events = [];
    pubsub.subscribe("ws:force-logout", (m) => events.push(m));
    store.anonymizeUser = jest.fn().mockRejectedValue(new Error("db down"));

    const res = await deleteWithPassword(app, a.token);
    expect(res.status).toBe(500);
    expect(store._raw.users.get(a.user.id).deletedAt).toBeNull();
    expect(delSpy).not.toHaveBeenCalled();
    expect(events).toHaveLength(0);
    delSpy.mockRestore();
  });
});

describe("Account deletion — group ownership", () => {
  let app, store;
  beforeEach(() => { ({ app, store } = buildApp()); });

  async function makeGroup(owner, members) {
    const res = await request(app).post("/api/chats/group").set(auth(owner.token)).send({ name: "G", memberIds: members.map((m) => m.user.id) });
    expect(res.status).toBe(201);
    return res.body.data.chat;
  }

  test("owner deleted → the oldest ADMIN becomes owner; owner's membership removed", async () => {
    const o = await register(app, { email: "o@g.io", displayName: "Owner" });
    const m1 = await register(app, { email: "m1@g.io", displayName: "M1" });
    const ad = await register(app, { email: "ad@g.io", displayName: "Admin" });
    const g = await makeGroup(o, [m1, ad]);
    await store.updateChatMember(g.id, ad.user.id, { role: "admin" });

    const res = await deleteWithPassword(app, o.token);
    expect(res.status).toBe(200);
    expect(res.body.data.transferredGroups).toEqual([{ chatId: g.id, newOwnerId: ad.user.id }]);
    expect((await store.findChatMember(g.id, ad.user.id)).role).toBe("owner");
    expect((await store.findChatMember(g.id, m1.user.id)).role).toBe("member");
    expect(await store.findChatMember(g.id, o.user.id)).toBeNull();
  });

  test("owner deleted, no admin → the oldest member becomes owner", async () => {
    const o = await register(app, { email: "o@g.io", displayName: "Owner" });
    const m1 = await register(app, { email: "m1@g.io", displayName: "M1" });
    const m2 = await register(app, { email: "m2@g.io", displayName: "M2" });
    const g = await makeGroup(o, [m1, m2]);
    const res = await deleteWithPassword(app, o.token);
    expect(res.body.data.transferredGroups).toEqual([{ chatId: g.id, newOwnerId: m1.user.id }]);
    expect((await store.findChatMember(g.id, m1.user.id)).role).toBe("owner");
  });

  test("a regular member is only removed from the group; group messages stay", async () => {
    const o = await register(app, { email: "o@g.io", displayName: "Owner" });
    const m1 = await register(app, { email: "m1@g.io", displayName: "M1" });
    const g = await makeGroup(o, [m1]);
    const sent = await request(app).post(`/api/chats/${g.id}/messages`).set(auth(m1.token)).send({ content: "grupta", type: "text" });
    expect((await deleteWithPassword(app, m1.token)).status).toBe(200);
    expect(await store.findChatMember(g.id, m1.user.id)).toBeNull();
    expect((await store.findChatMember(g.id, o.user.id)).role).toBe("owner");
    expect(store._raw.messages.has(sent.body.data.message.id)).toBe(true);
  });
});

describe("Account deletion — afterwards", () => {
  let app, store, a, b, c;

  beforeEach(async () => {
    ({ app, store } = buildApp());
    a = await register(app, { email: "a@after.io", phoneNumber: "+90 555 430 0001", displayName: "Alice Gone" });
    b = await register(app, { email: "b@after.io", displayName: "Bob" });
    c = await register(app, { email: "c@after.io", displayName: "Carol" });
    await request(app).post("/api/chats/direct").set(auth(a.token)).send({ otherUserId: b.user.id });
  });

  test("old access token, password login, OTP login and refresh all fail", async () => {
    expect((await deleteWithPassword(app, a.token)).status).toBe(200);

    expect((await request(app).get("/api/auth/me").set(auth(a.token))).status).toBe(401);
    expect((await request(app).post("/api/auth/login").send({ identifier: "a@after.io", password: "verysecure123" })).status).toBe(401);
    expect((await request(app).post("/api/auth/login").send({ identifier: "+90 555 430 0001", password: "verysecure123" })).status).toBe(401);
    expect((await request(app).post("/api/auth/otp/request").send({ phone: "+90 555 430 0001", purpose: "login" })).status).toBe(404);
    const refresh = await request(app).post("/api/auth/refresh").set("Cookie", a.cookie);
    expect(refresh.status).toBe(401);
    // A second deletion attempt with the old token is rejected too
    expect((await deleteWithPassword(app, a.token)).status).toBe(401);
  });

  test("not listed, not found by search (also not by the anonymized name), not matched from contacts", async () => {
    expect((await deleteWithPassword(app, a.token)).status).toBe(200);

    const list = (await request(app).get("/api/users").set(auth(b.token))).body.data.users;
    expect(list.some((u) => u.id === a.user.id)).toBe(false);
    for (const q of ["Silinmiş", "Alice", "a@after.io"]) {
      const res = await request(app).get(`/api/users/search?q=${encodeURIComponent(q)}`).set(auth(b.token));
      expect(res.body.data.users.some((u) => u.id === a.user.id)).toBe(false);
    }
    const match = await request(app).post("/api/contacts/match").set(auth(b.token)).send({ contacts: [{ name: "A", phone: "+90 555 430 0001" }] });
    expect(match.body.data.matched.some((u) => u.id === a.user.id)).toBe(false);
  });

  test("no new message in the direct chat, no new direct chat, no adding to a group (403)", async () => {
    const direct = (await request(app).post("/api/chats/direct").set(auth(b.token)).send({ otherUserId: a.user.id })).body.data.chat;
    expect((await deleteWithPassword(app, a.token)).status).toBe(200);

    const send = await request(app).post(`/api/chats/${direct.id}/messages`).set(auth(b.token)).send({ content: "hello?", type: "text" });
    expect(send.status).toBe(403);

    // The existing chat still opens (history stays) …
    expect((await request(app).post("/api/chats/direct").set(auth(b.token)).send({ otherUserId: a.user.id })).status).toBe(200);
    // … but nobody can start a new one
    expect((await request(app).post("/api/chats/direct").set(auth(c.token)).send({ otherUserId: a.user.id })).status).toBe(403);

    expect((await request(app).post("/api/chats/group").set(auth(b.token)).send({ name: "G", memberIds: [a.user.id] })).status).toBe(403);
    const g = (await request(app).post("/api/chats/group").set(auth(b.token)).send({ name: "G2", memberIds: [c.user.id] })).body.data.chat;
    expect((await request(app).post(`/api/chats/${g.id}/members`).set(auth(b.token)).send({ userId: a.user.id })).status).toBe(403);
  });

  test("the same email and phone can register again as a NEW account", async () => {
    expect((await deleteWithPassword(app, a.token)).status).toBe(200);
    const again = await register(app, { email: "a@after.io", displayName: "Alice Again" });
    expect(again.user.id).not.toBe(a.user.id);
    const againPhone = await register(app, { phoneNumber: "+90 555 430 0001", displayName: "Phone Again" });
    expect(againPhone.user.id).not.toBe(a.user.id);
  });
});

describe("Account deletion — Stripe", () => {
  const savedKey = process.env.STRIPE_SECRET_KEY;
  afterEach(() => {
    if (savedKey === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = savedKey;
    jest.dontMock("stripe");
  });

  function mockStripe(fake) {
    jest.doMock("stripe", () => jest.fn(() => fake));
  }

  test("live subscriptions found by metadata.userId are canceled before the account is anonymized", async () => {
    const fake = {
      subscriptions: {
        search: jest.fn().mockResolvedValue({ data: [{ id: "sub_live", status: "active" }, { id: "sub_old", status: "canceled" }] }),
        cancel: jest.fn().mockResolvedValue({}),
      },
    };
    mockStripe(fake);
    process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
    const { app, store } = buildApp();
    const a = await register(app, { email: "s@pay.io", displayName: "Payer" });

    const res = await deleteWithPassword(app, a.token);
    expect(res.status).toBe(200);
    expect(res.body.data.subscriptionsCanceled).toBe(1);
    expect(fake.subscriptions.search.mock.calls[0][0].query).toBe(`metadata['userId']:'${a.user.id}'`);
    expect(fake.subscriptions.cancel).toHaveBeenCalledWith("sub_live");
    expect(fake.subscriptions.cancel).not.toHaveBeenCalledWith("sub_old");
    expect(store._raw.users.get(a.user.id).deletedAt).toBeTruthy();
  });

  test("Stripe error → 503 and the account is NOT deleted", async () => {
    mockStripe({ subscriptions: { search: jest.fn().mockRejectedValue(new Error("stripe down")), cancel: jest.fn() } });
    process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
    const { app, store } = buildApp();
    const a = await register(app, { email: "s@pay.io", displayName: "Payer" });

    const res = await deleteWithPassword(app, a.token);
    expect(res.status).toBe(503);
    const u = store._raw.users.get(a.user.id);
    expect(u.deletedAt).toBeNull();
    expect(u.email).toBe("s@pay.io");
  });

  test("Stripe not configured → deletion still works", async () => {
    delete process.env.STRIPE_SECRET_KEY;
    const { app, store } = buildApp();
    const a = await register(app, { email: "s@pay.io", displayName: "Payer" });
    expect((await deleteWithPassword(app, a.token)).status).toBe(200);
    expect(store._raw.users.get(a.user.id).deletedAt).toBeTruthy();
  });
});

describe("Account deletion — WebSocket", () => {
  let httpServer, wsAddress, store, pubsub, signAccessToken;

  beforeEach(async () => {
    jest.resetModules();
    store = createMemoryStore();
    jest.doMock(path.resolve(__dirname, "../../server/db/store.js"), () => store, { virtual: false });
    ({ signAccessToken } = require("../../server/utils/jwt"));
    pubsub = require("../../server/utils/pubsub");
    const { createSocketServer } = require("../../server/ws/socketServer");
    httpServer = http.createServer();
    createSocketServer(httpServer);
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    wsAddress = `ws://127.0.0.1:${httpServer.address().port}/ws`;
  });

  afterEach(async () => {
    if (httpServer && httpServer.listening) await new Promise((r) => httpServer.close(() => r()));
  });

  function connect(userId) {
    const ws = new WebSocket(`${wsAddress}?token=${encodeURIComponent(signAccessToken({ id: userId, role: "user" }))}`);
    const closed = new Promise((resolve) => ws.on("close", (code) => resolve(code)));
    const opened = new Promise((resolve, reject) => { ws.on("open", resolve); ws.on("error", reject); });
    return { ws, opened, closed };
  }

  test("an open socket is closed with 4003 on ws:force-logout; other users stay connected", async () => {
    const a = await store.createUser({ email: "a@ws.io", passwordHash: "x", displayName: "A" });
    const b = await store.createUser({ email: "b@ws.io", passwordHash: "x", displayName: "B" });
    const sa = connect(a.id); const sb = connect(b.id);
    await sa.opened; await sb.opened;

    pubsub.publish("ws:force-logout", { userId: a.id, reason: "account_deleted" });
    expect(await sa.closed).toBe(4003);
    expect(sb.ws.readyState).toBe(WebSocket.OPEN);
    sb.ws.close();
  });

  test("a deleted account cannot (re)connect: closed with 4003", async () => {
    const a = await store.createUser({ email: "a@ws.io", passwordHash: "x", displayName: "A" });
    await store.anonymizeUser(a.id, { displayName: DELETED_NAME });
    const s = connect(a.id);
    expect(await s.closed).toBe(4003);
  });
});

describe("Account deletion — real store.anonymizeUser (Prisma stubbed)", () => {
  test("runs inside one $transaction: hands over groups, removes personal rows, anonymizes, keeps KVKK fields", async () => {
    const store = jest.requireActual("../../server/db/store");
    const calls = [];
    const rec = (name, result) => jest.fn(async (args) => { calls.push([name, args]); return typeof result === "function" ? result(args) : result; });
    const user = { id: "u1", phoneNumber: "905550000001", avatarUrl: "/api/media/av1", deletedAt: null, kvkkAcceptedAt: new Date(), kvkkVersion: "2026-11" };
    const tx = {
      user: { findUnique: rec("user.findUnique", user), update: rec("user.update", {}) },
      chatMember: {
        findMany: rec("chatMember.findMany", (args) => (args.where.userId === "u1"
          ? [{ chatId: "g1", role: "owner" }, { chatId: "g2", role: "member" }]
          : [{ userId: "m1", role: "member" }, { userId: "ad", role: "admin" }])),
        update: rec("chatMember.update", {}),
        deleteMany: rec("chatMember.deleteMany", { count: 2 }),
      },
      refreshToken: { deleteMany: rec("refreshToken.deleteMany", { count: 0 }) },
      passwordResetToken: { deleteMany: rec("passwordResetToken.deleteMany", { count: 0 }) },
      pushSubscription: { deleteMany: rec("pushSubscription.deleteMany", { count: 0 }) },
      pairingToken: { deleteMany: rec("pairingToken.deleteMany", { count: 0 }) },
      blockedUser: { deleteMany: rec("blockedUser.deleteMany", { count: 0 }) },
      hiddenMessage: { deleteMany: rec("hiddenMessage.deleteMany", { count: 0 }) },
      starredMessage: { deleteMany: rec("starredMessage.deleteMany", { count: 0 }) },
      chatListMember: { deleteMany: rec("chatListMember.deleteMany", { count: 0 }) },
      chatList: { deleteMany: rec("chatList.deleteMany", { count: 0 }) },
      otpCode: { deleteMany: rec("otpCode.deleteMany", { count: 0 }) },
    };
    const saved = store.prisma.$transaction;
    let txCount = 0;
    store.prisma.$transaction = async (fn) => { txCount++; return fn(tx); };
    try {
      const out = await store.anonymizeUser("u1", { displayName: DELETED_NAME });
      expect(txCount).toBe(1);
      expect(out).toEqual({ avatarUrl: "/api/media/av1", transferredGroups: [{ chatId: "g1", newOwnerId: "ad" }], groupChatIds: ["g1", "g2"] });

      const names = calls.map((c) => c[0]);
      // ownership handover happens before the group memberships are deleted
      expect(names.indexOf("chatMember.update")).toBeLessThan(names.indexOf("chatMember.deleteMany"));
      expect(calls.find((c) => c[0] === "chatMember.update")[1]).toEqual({ where: { chatId_userId: { chatId: "g1", userId: "ad" } }, data: { role: "owner" } });
      expect(calls.find((c) => c[0] === "chatMember.deleteMany")[1]).toEqual({ where: { userId: "u1", chat: { type: "group" } } });
      expect(calls.find((c) => c[0] === "otpCode.deleteMany")[1]).toEqual({ where: { phone: "905550000001" } });
      expect(calls.find((c) => c[0] === "blockedUser.deleteMany")[1]).toEqual({ where: { OR: [{ blockerId: "u1" }, { blockedId: "u1" }] } });
      // OTP codes are removed while the phone number is still known; the user row is updated last
      expect(names[names.length - 1]).toBe("user.update");

      const data = calls.find((c) => c[0] === "user.update")[1].data;
      expect(data).toMatchObject({ displayName: DELETED_NAME, email: null, phoneNumber: null, passwordHash: null, avatarUrl: null, bio: "", subscriptionStatus: null, status: "offline", tokenVersion: { increment: 1 } });
      expect(data.deletedAt).toBeInstanceOf(Date);
      expect(data).not.toHaveProperty("kvkkAcceptedAt");
      expect(data).not.toHaveProperty("kvkkVersion");
      // no message / chat / report deletion
      expect(names.some((n) => /^(message|chat|report|translation)\./.test(n))).toBe(false);
    } finally {
      store.prisma.$transaction = saved;
    }
  });

  test("already deleted or missing user → null, nothing written", async () => {
    const store = jest.requireActual("../../server/db/store");
    const update = jest.fn();
    const tx = { user: { findUnique: jest.fn().mockResolvedValue({ id: "u1", deletedAt: new Date() }), update } };
    const saved = store.prisma.$transaction;
    store.prisma.$transaction = async (fn) => fn(tx);
    try {
      expect(await store.anonymizeUser("u1", { displayName: DELETED_NAME })).toBeNull();
      expect(update).not.toHaveBeenCalled();
    } finally {
      store.prisma.$transaction = saved;
    }
  });
});

describe("Account deletion — migration and KVKK text", () => {
  test("migration only adds the nullable deleted_at column", () => {
    const sql = fs.readFileSync(path.join(ROOT, "server/db/prisma/migrations/20261201000000_add_user_deleted_at/migration.sql"), "utf8");
    const statements = sql.split("\n").filter((l) => l.trim() && !l.trim().startsWith("--")).join("\n").split(";").map((s) => s.trim()).filter(Boolean);
    expect(statements).toEqual(['ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ']);
    expect(statements.join("\n")).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|NOT NULL|DEFAULT)\b/i);
    const schema = fs.readFileSync(path.join(ROOT, "server/db/prisma/schema.prisma"), "utf8");
    expect(schema).toMatch(/deletedAt\s+DateTime\?\s+@map\("deleted_at"\)/);
  });

  test("KVKK page describes in-app deletion and what is kept", () => {
    const page = fs.readFileSync(path.join(ROOT, "client/src/pages/KvkkPage.jsx"), "utf8");
    expect(page).toContain("Son güncelleme: Aralık 2026");
    expect(page).toContain("Profil &gt; Hesabımı sil");
    expect(page).toContain("'Silinmiş kullanıcı' adıyla saklanmaya devam eder");
  });
});
