const fs = require("fs");
const http = require("http");
const path = require("path");
const WebSocket = require("ws");
const request = require("supertest");
const { buildApp, createMemoryStore } = require("../helpers/buildApp");

/**
 * SMS password reset + session revocation on password change.
 *
 *   POST /api/auth/password-reset/sms/request  { phone }                     → same answer for any number
 *   POST /api/auth/password-reset/sms/confirm  { phone, code, newPassword }  → set password, revoke sessions
 *
 * users.password_changed_at (whole seconds) makes access tokens issued in an
 * earlier second invalid; refresh tokens are revoked; sockets get 4002.
 * The tests move Date.now forward 2 s before a password change so the
 * "earlier second" rule is exercised deterministically.
 */

const ROOT = path.resolve(__dirname, "../..");
const PHONE = "+90 555 610 0001";
const PHONE_N = "905556100001";

function advanceClock(ms) {
  const realNow = Date.now.bind(Date);
  return jest.spyOn(Date, "now").mockImplementation(() => realNow() + ms);
}

async function registerPhonePw(app, phone = PHONE, password = "oldpassword1") {
  const res = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, phoneNumber: phone, password, displayName: "Phone User", primaryLang: "en" });
  expect(res.status).toBe(201);
  return { token: res.body.data.accessToken, user: res.body.data.user, cookie: res.headers["set-cookie"] };
}

async function requestCode(app, phone = PHONE) {
  const res = await request(app).post("/api/auth/password-reset/sms/request").send({ phone });
  expect(res.status).toBe(200);
  return res;
}

const confirm = (app, body) => request(app).post("/api/auth/password-reset/sms/confirm").send({ phone: PHONE, ...body });
const login = (app, identifier, password) => request(app).post("/api/auth/login").send({ identifier, password });

describe("SMS password reset — request", () => {
  let app, store;
  beforeEach(() => { ({ app, store } = buildApp()); });

  test("same answer for registered and unregistered numbers; a code is created only for the registered one", async () => {
    await registerPhonePw(app);
    const known = await requestCode(app, PHONE);
    const unknown = await requestCode(app, "+90 555 610 9999");
    expect(unknown.body.message).toBe(known.body.message);
    expect(known.body.dev.code).toMatch(/^\d{6}$/);           // dev only
    expect(unknown.body.dev).toBeUndefined();
    expect(store._raw.otpCodes.filter((o) => o.purpose === "reset_password").map((o) => o.phone)).toEqual([PHONE_N]);
  });

  test("a deleted account gets no code", async () => {
    const a = await registerPhonePw(app);
    await store.anonymizeUser(a.user.id, { displayName: "Silinmiş kullanıcı" });
    await requestCode(app, PHONE);
    expect(store._raw.otpCodes.some((o) => o.purpose === "reset_password")).toBe(false);
  });

  test("public /auth/otp/request does not accept the reset_password purpose", async () => {
    await registerPhonePw(app);
    const res = await request(app).post("/api/auth/otp/request").send({ phone: PHONE, purpose: "reset_password" });
    expect(res.status).toBe(400);
  });
});

describe("SMS password reset — confirm", () => {
  let app, store;
  beforeEach(() => { ({ app, store } = buildApp()); });

  test("wrong code → 400, password unchanged; right code → new password works, old does not; code is single-use", async () => {
    await registerPhonePw(app);
    const code = (await requestCode(app)).body.dev.code;

    const wrong = await confirm(app, { code: code === "000000" ? "111111" : "000000", newPassword: "newpassword1" });
    expect(wrong.status).toBe(400);
    expect((await login(app, PHONE, "oldpassword1")).status).toBe(200);

    const ok = await confirm(app, { code, newPassword: "newpassword1" });
    expect(ok.status).toBe(200);
    expect((await login(app, PHONE, "newpassword1")).status).toBe(200);
    expect((await login(app, PHONE, "oldpassword1")).status).toBe(401);

    const reuse = await confirm(app, { code, newPassword: "another-pass1" });
    expect(reuse.status).toBe(400);
  });

  test("short password and malformed code are rejected by validation", async () => {
    await registerPhonePw(app);
    const code = (await requestCode(app)).body.dev.code;
    expect((await confirm(app, { code, newPassword: "short" })).status).toBe(400);
    expect((await confirm(app, { code: "12", newPassword: "newpassword1" })).status).toBe(400);
  });

  test("unknown number → same 400 as a wrong code", async () => {
    const res = await request(app).post("/api/auth/password-reset/sms/confirm").send({ phone: "+90 555 610 8888", code: "123456", newPassword: "newpassword1" });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Invalid verification code.");
  });

  test("SMS-only account (no password) can set its first password, then log in with it", async () => {
    const signupCode = (await request(app).post("/api/auth/otp/request").send({ phone: PHONE, purpose: "signup" })).body.data.dev.code;
    const signup = await request(app).post("/api/auth/otp/verify").send({ kvkkAccepted: true, phone: PHONE, code: signupCode, purpose: "signup", displayName: "Sms Only" });
    expect(signup.body.data.user.hasPassword).toBe(false);

    const code = (await requestCode(app)).body.dev.code;
    expect((await confirm(app, { code, newPassword: "firstpassword1" })).status).toBe(200);

    const li = await login(app, PHONE, "firstpassword1");
    expect(li.status).toBe(200);
    expect(li.body.data.user.hasPassword).toBe(true);
  });

  test("purposes are isolated: a reset code cannot log in, a login code cannot reset", async () => {
    await registerPhonePw(app);
    const resetCode = (await requestCode(app)).body.dev.code;
    const asLogin = await request(app).post("/api/auth/otp/verify").send({ phone: PHONE, code: resetCode, purpose: "login" });
    expect(asLogin.status).toBe(400);

    const loginCode = (await request(app).post("/api/auth/otp/request").send({ phone: PHONE, purpose: "login" })).body.data.dev.code;
    if (loginCode !== resetCode) {
      expect((await confirm(app, { code: loginCode, newPassword: "newpassword1" })).status).toBe(400);
    }
    expect((await confirm(app, { code: resetCode, newPassword: "newpassword1" })).status).toBe(200);
  });
});

describe("Password change revokes all sessions", () => {
  let app, store;
  beforeEach(() => { ({ app, store } = buildApp()); });

  test("SMS reset: old access token and refresh cookie stop working; ws:force-logout 4002 published; new login works", async () => {
    const a = await registerPhonePw(app);
    const pubsub = require("../../server/utils/pubsub");
    const events = [];
    pubsub.subscribe("ws:force-logout", (m) => events.push(m));
    const code = (await requestCode(app)).body.dev.code;

    const clock = advanceClock(2000);
    try {
      expect((await confirm(app, { code, newPassword: "newpassword1" })).status).toBe(200);
      expect(store._raw.users.get(a.user.id).passwordChangedAt).toBeTruthy();

      expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${a.token}`)).status).toBe(401);
      expect((await request(app).post("/api/auth/refresh").set("Cookie", a.cookie)).status).toBe(401);
      expect(events).toContainEqual(expect.objectContaining({ userId: a.user.id, code: 4002 }));

      const li = await login(app, PHONE, "newpassword1");
      expect(li.status).toBe(200);
      expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${li.body.data.accessToken}`)).status).toBe(200);
    } finally {
      clock.mockRestore();
    }
  });

  test("email reset now revokes access tokens too (not only refresh tokens)", async () => {
    const reg = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, email: "mail@reset.io", password: "oldpassword1", displayName: "Mail", primaryLang: "en" });
    const oldToken = reg.body.data.accessToken;
    const token = (await request(app).post("/api/auth/request-password-reset").send({ email: "mail@reset.io" })).body.dev.token;

    const clock = advanceClock(2000);
    try {
      expect((await request(app).post("/api/auth/reset-password").send({ token, newPassword: "newpassword1" })).status).toBe(200);
      expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${oldToken}`)).status).toBe(401);
    } finally {
      clock.mockRestore();
    }
  });

  test("an SMS reset also voids a pending email reset link", async () => {
    const reg = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, email: "both@reset.io", phoneNumber: PHONE, password: "oldpassword1", displayName: "Both", primaryLang: "en" });
    expect(reg.status).toBe(201);
    const mailToken = (await request(app).post("/api/auth/request-password-reset").send({ email: "both@reset.io" })).body.dev.token;
    const code = (await requestCode(app)).body.dev.code;
    expect((await confirm(app, { code, newPassword: "newpassword1" })).status).toBe(200);
    const late = await request(app).post("/api/auth/reset-password").send({ token: mailToken, newPassword: "hijacked-pass1" });
    expect(late.status).toBe(400);
  });

  test("passwordChangedAt is never shown to other users", () => {
    const { publicUser } = require("../../server/utils/publicUser");
    expect(publicUser({ id: "1", displayName: "X", passwordChangedAt: new Date().toISOString() })).not.toHaveProperty("passwordChangedAt");
  });
});

describe("utils/sessions", () => {
  const { passwordChangeTimestamp, isTokenRevoked } = require("../../server/utils/sessions");

  test("timestamp is floored to the second", () => {
    expect(passwordChangeTimestamp(1_700_000_000_987).getTime()).toBe(1_700_000_000_000);
  });

  test("token from an earlier second is revoked; same or later second is not; no change → never revoked", () => {
    const changedAt = passwordChangeTimestamp(1_700_000_010_500).toISOString(); // second 1_700_000_010
    const user = { passwordChangedAt: changedAt };
    expect(isTokenRevoked({ iat: 1_700_000_009 }, user)).toBe(true);
    expect(isTokenRevoked({ iat: 1_700_000_010 }, user)).toBe(false);
    expect(isTokenRevoked({ iat: 1_700_000_011 }, user)).toBe(false);
    expect(isTokenRevoked({ iat: 1 }, { passwordChangedAt: null })).toBe(false);
  });
});

describe("WebSocket — session revoked", () => {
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

  function connect(token) {
    const ws = new WebSocket(`${wsAddress}?token=${encodeURIComponent(token)}`);
    const closed = new Promise((resolve) => ws.on("close", (code) => resolve(code)));
    const opened = new Promise((resolve) => ws.on("open", resolve));
    ws.on("error", () => {});
    return { ws, opened, closed };
  }

  test("open socket is closed with 4002 when sessions are revoked", async () => {
    const u = await store.createUser({ email: "w@ws.io", passwordHash: "x", displayName: "W" });
    const s = connect(signAccessToken({ id: u.id, role: "user" }));
    await s.opened;
    pubsub.publish("ws:force-logout", { userId: u.id, code: 4002 });
    expect(await s.closed).toBe(4002);
  });

  test("a token issued before the password change cannot connect (4002)", async () => {
    const u = await store.createUser({ email: "w@ws.io", passwordHash: "x", displayName: "W" });
    const oldToken = signAccessToken({ id: u.id, role: "user" });
    store._raw.users.get(u.id).passwordChangedAt = new Date((Math.floor(Date.now() / 1000) + 2) * 1000).toISOString();
    const s = connect(oldToken);
    expect(await s.closed).toBe(4002);
  });
});

describe("Migration", () => {
  test("only adds the nullable password_changed_at column", () => {
    const sql = fs.readFileSync(path.join(ROOT, "server/db/prisma/migrations/20261202000000_add_password_changed_at/migration.sql"), "utf8");
    const statements = sql.split("\n").filter((l) => l.trim() && !l.trim().startsWith("--")).join("\n").split(";").map((s) => s.trim()).filter(Boolean);
    expect(statements).toEqual(['ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_changed_at" TIMESTAMPTZ']);
    expect(statements.join("\n")).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|NOT NULL|DEFAULT)\b/i);
    const schema = fs.readFileSync(path.join(ROOT, "server/db/prisma/schema.prisma"), "utf8");
    expect(schema).toMatch(/passwordChangedAt\s+DateTime\?\s+@map\("password_changed_at"\)/);
  });
});
