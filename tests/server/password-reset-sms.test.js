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
 * A password change bumps users.token_version in the same transaction, so
 * every older access/refresh token is rejected at once (no time window — the
 * tests use tokens from the same second); sockets get 4002.
 */

const ROOT = path.resolve(__dirname, "../..");
const PHONE = "+90 555 610 0001";
const PHONE_N = "905556100001";

async function registerPhonePw(app, phone = PHONE, password = "oldpassword1") {
  const res = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, phoneNumber: phone, password, displayName: "Phone User", primaryLang: "en" });
  expect(res.status).toBe(201);
  return { token: res.body.data.accessToken, user: res.body.data.user, cookie: res.headers["set-cookie"] };
}

// The request answers at once; the SMS job runs in the background.
const flushBackground = () => require("../../server/modules/auth/auth.service")._flushBackgroundForTests();

async function requestCode(app, phone = PHONE) {
  const res = await request(app).post("/api/auth/password-reset/sms/request").send({ phone });
  expect(res.status).toBe(200);
  await flushBackground();
  return res;
}

// Request + read the code the background job stored (mock store, test SMS mode)
async function getResetCode(app, phone = PHONE) {
  await requestCode(app, phone);
  const store = require("../../server/db/store");
  const normalized = require("../../server/utils/phone").normalizePhone(phone);
  const codes = store._raw.otpCodes.filter((o) => o.purpose === "reset_password" && o.phone === normalized && !o.consumed);
  return codes.length ? codes[codes.length - 1].code : null;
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
    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toEqual(known.body);
    expect(known.body).not.toHaveProperty("dev");
    expect(store._raw.otpCodes.filter((o) => o.purpose === "reset_password").map((o) => o.phone)).toEqual([PHONE_N]);
  });

  test("registered, unregistered and over-the-limit numbers get the same status and body", async () => {
    await registerPhonePw(app);
    const authService = require("../../server/modules/auth/auth.service");
    // Use up the per-number limit (5) directly, so the IP limiter (also 5) is not what answers
    for (let i = 0; i < 5; i++) authService.requestPasswordResetSms(PHONE);
    await flushBackground();
    const before = store._raw.otpCodes.filter((o) => o.purpose === "reset_password").length;

    const limited = await requestCode(app, PHONE);
    const registeredOther = await registerPhonePw(app, "+90 555 610 0002").then(() => requestCode(app, "+90 555 610 0002"));
    const unregistered = await requestCode(app, "+90 555 610 9999");

    for (const r of [registeredOther, unregistered]) {
      expect(r.status).toBe(limited.status);
      expect(r.body).toEqual(limited.body);
    }
    // the over-limit request created no new code; the other registered number got one
    const resetCodes = store._raw.otpCodes.filter((o) => o.purpose === "reset_password");
    expect(resetCodes.filter((o) => o.phone === PHONE_N)).toHaveLength(before);
    expect(resetCodes.some((o) => o.phone === "905556100002")).toBe(true);
  });

  test("the response does not wait for the SMS provider", async () => {
    await registerPhonePw(app);
    const otp = require("../../server/utils/otp");
    let release;
    const spy = jest.spyOn(otp, "requestOtp").mockImplementation(() => new Promise((r) => { release = r; }));
    const started = Date.now();
    const res = await request(app).post("/api/auth/password-reset/sms/request").send({ phone: PHONE });
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1500);
    // the background job reached the (still pending) provider call after the response
    await new Promise((r) => setTimeout(r, 50));
    expect(spy).toHaveBeenCalledWith("905556100001", "reset_password");
    release({ sent: true });
    await flushBackground();
    spy.mockRestore();
  });

  test("a failing SMS provider is not visible in the response", async () => {
    await registerPhonePw(app);
    const otp = require("../../server/utils/otp");
    const spy = jest.spyOn(otp, "requestOtp").mockRejectedValue(new Error("twilio down"));
    const err = jest.spyOn(console, "error").mockImplementation(() => {});
    const res = await requestCode(app, PHONE);
    expect(res.status).toBe(200);
    expect(err.mock.calls.map((a) => a.join(" ")).join("\n")).not.toContain("905556100001");
    spy.mockRestore(); err.mockRestore();
  });

  test("malformed input is still a 400 (format only — says nothing about registration)", async () => {
    const res = await request(app).post("/api/auth/password-reset/sms/request").send({ phone: "abc" });
    expect(res.status).toBe(400);
  });

  test("the IP-based otpLimiter still applies (6th request from one IP → 429)", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await request(app).post("/api/auth/password-reset/sms/request").send({ phone: `+90 555 610 10${i}0` })).status).toBe(200);
    }
    expect((await request(app).post("/api/auth/password-reset/sms/request").send({ phone: "+90 555 610 1999" })).status).toBe(429);
    await flushBackground();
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
    const code = await getResetCode(app);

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
    const code = await getResetCode(app);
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
    const signup = await request(app).post("/api/auth/otp/verify").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, phone: PHONE, code: signupCode, purpose: "signup", displayName: "Sms Only" });
    expect(signup.body.data.user.hasPassword).toBe(false);

    const code = await getResetCode(app);
    expect((await confirm(app, { code, newPassword: "firstpassword1" })).status).toBe(200);

    const li = await login(app, PHONE, "firstpassword1");
    expect(li.status).toBe(200);
    expect(li.body.data.user.hasPassword).toBe(true);
  });

  test("purposes are isolated: a reset code cannot log in, a login code cannot reset", async () => {
    await registerPhonePw(app);
    const resetCode = await getResetCode(app);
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
    const code = await getResetCode(app);

    // No clock trick: the old token is from the SAME second and must still be rejected.
    expect((await confirm(app, { code, newPassword: "newpassword1" })).status).toBe(200);
    expect(store._raw.users.get(a.user.id).tokenVersion).toBe(1);

    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${a.token}`)).status).toBe(401);
    expect((await request(app).post("/api/auth/refresh").set("Cookie", a.cookie)).status).toBe(401);
    expect(events).toContainEqual(expect.objectContaining({ userId: a.user.id, code: 4002 }));

    const li = await login(app, PHONE, "newpassword1");
    expect(li.status).toBe(200);
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${li.body.data.accessToken}`)).status).toBe(200);
  });

  test("email reset revokes access tokens too — even one issued in the same second", async () => {
    const reg = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: "mail@reset.io", password: "oldpassword1", displayName: "Mail", primaryLang: "en" });
    const oldToken = reg.body.data.accessToken;
    const token = (await request(app).post("/api/auth/request-password-reset").send({ email: "mail@reset.io" })).body.dev.token;

    expect((await request(app).post("/api/auth/reset-password").send({ token, newPassword: "newpassword1" })).status).toBe(200);
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${oldToken}`)).status).toBe(401);
  });

  test("an SMS reset also voids a pending email reset link", async () => {
    const reg = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: "both@reset.io", phoneNumber: PHONE, password: "oldpassword1", displayName: "Both", primaryLang: "en" });
    expect(reg.status).toBe(201);
    const mailToken = (await request(app).post("/api/auth/request-password-reset").send({ email: "both@reset.io" })).body.dev.token;
    const code = await getResetCode(app);
    expect((await confirm(app, { code, newPassword: "newpassword1" })).status).toBe(200);
    const late = await request(app).post("/api/auth/reset-password").send({ token: mailToken, newPassword: "hijacked-pass1" });
    expect(late.status).toBe(400);
  });

  test("passwordChangedAt and tokenVersion are never shown to other users", () => {
    const { publicUser } = require("../../server/utils/publicUser");
    const pub = publicUser({ id: "1", displayName: "X", passwordChangedAt: new Date().toISOString(), tokenVersion: 3 });
    expect(pub).not.toHaveProperty("passwordChangedAt");
    expect(pub).not.toHaveProperty("tokenVersion");
  });
});

describe("utils/sessions + utils/jwt — session version", () => {
  const { isTokenRevoked } = require("../../server/utils/sessions");
  const { signAccessToken, signRefreshToken, verifyToken } = require("../../server/utils/jwt");

  test("tokens carry the version; a missing version counts as 0 (pre-deploy tokens stay valid at version 0)", () => {
    expect(verifyToken(signAccessToken({ id: "u", role: "user", tokenVersion: 4 })).tv).toBe(4);
    expect(verifyToken(signRefreshToken({ id: "u", tokenVersion: 4 })).tv).toBe(4);
    expect(verifyToken(signAccessToken({ id: "u", role: "user" })).tv).toBe(0);
    expect(isTokenRevoked({ sub: "u" }, { tokenVersion: 0 })).toBe(false); // legacy token without tv
  });

  test("only an exact version match is accepted — no time window", () => {
    expect(isTokenRevoked({ tv: 0 }, { tokenVersion: 1 })).toBe(true);
    expect(isTokenRevoked({ tv: 1 }, { tokenVersion: 1 })).toBe(false);
    expect(isTokenRevoked({ tv: 2 }, { tokenVersion: 1 })).toBe(true);
    expect(isTokenRevoked({}, { tokenVersion: 1 })).toBe(true);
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

  test("a token of an older session version cannot connect (4002), even from the same second", async () => {
    const u = await store.createUser({ email: "w@ws.io", passwordHash: "x", displayName: "W" });
    const oldToken = signAccessToken({ id: u.id, role: "user", tokenVersion: 0 });
    await store.changePasswordAndRevokeSessions(u.id, "new-hash"); // version 0 → 1
    const s = connect(oldToken);
    expect(await s.closed).toBe(4002);

    const fresh = connect(signAccessToken({ id: u.id, role: "user", tokenVersion: 1 }));
    await fresh.opened;
    expect(fresh.ws.readyState).toBe(WebSocket.OPEN);
    fresh.ws.close();
  });
});

describe("SMS reset — per-number limit in the database", () => {
  let app, store;
  beforeEach(() => { ({ app, store } = buildApp()); });
  const svc = () => require("../../server/modules/auth/auth.service");

  test("rows hold only an HMAC-SHA256 hash of the number + purpose (never the number)", async () => {
    await registerPhonePw(app);
    await requestCode(app, PHONE);
    await requestCode(app, "+90 555 610 9999"); // unregistered numbers count too
    const rows = store._raw.smsRateLimits;
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.phoneHash).toMatch(/^[0-9a-f]{64}$/);
      expect(r.purpose).toBe("reset_password");
      expect(JSON.stringify(r)).not.toContain("5556100001");
      expect(JSON.stringify(r)).not.toContain("5556109999");
    }
    expect(rows[0].phoneHash).not.toBe(rows[1].phoneHash);
  });

  test("the limit survives a restart (fresh module instance, same database)", async () => {
    await registerPhonePw(app);
    for (let i = 0; i < 5; i++) svc().requestPasswordResetSms(PHONE);
    await svc()._flushBackgroundForTests();
    expect(store._raw.otpCodes.filter((o) => o.purpose === "reset_password")).toHaveLength(5);

    // "Restart": new auth.service module, same store
    jest.resetModules();
    jest.doMock(path.resolve(__dirname, "../../server/db/store.js"), () => store, { virtual: false });
    const fresh = require("../../server/modules/auth/auth.service");
    fresh.requestPasswordResetSms(PHONE);
    await fresh._flushBackgroundForTests();
    expect(store._raw.otpCodes.filter((o) => o.purpose === "reset_password")).toHaveLength(5);
  });

  test("only the last 10 minutes count", async () => {
    await registerPhonePw(app);
    for (let i = 0; i < 5; i++) svc().requestPasswordResetSms(PHONE);
    await svc()._flushBackgroundForTests();
    for (const r of store._raw.smsRateLimits) r.createdAt = new Date(Date.now() - 11 * 60 * 1000);
    // otp.js test-SMS mode has its own 5/10 min cap on stored codes — age those too
    for (const o of store._raw.otpCodes) o.createdAt = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    await requestCode(app, PHONE);
    expect(store._raw.otpCodes.filter((o) => o.purpose === "reset_password")).toHaveLength(6);
  });

  test("a database error fails closed: no SMS, same response, number not logged", async () => {
    await registerPhonePw(app);
    const spy = jest.spyOn(store, "countRecentSmsRateLimits").mockRejectedValue(new Error("db down"));
    const err = jest.spyOn(console, "error").mockImplementation(() => {});
    const res = await requestCode(app, PHONE);
    expect(res.status).toBe(200);
    expect(store._raw.otpCodes.some((o) => o.purpose === "reset_password")).toBe(false);
    expect(err.mock.calls.map((a) => a.join(" ")).join("\n")).not.toContain("5556100001");
    spy.mockRestore(); err.mockRestore();
  });

  test("purgeOldSmsRateLimits deletes rows older than 1 hour, keeps recent ones", async () => {
    await requestCode(app, PHONE);
    await requestCode(app, "+90 555 610 9999");
    store._raw.smsRateLimits[0].createdAt = new Date(Date.now() - 61 * 60 * 1000);
    expect(await svc().purgeOldSmsRateLimits()).toBe(1);
    expect(store._raw.smsRateLimits).toHaveLength(1);
  });

  test("migration only creates the new table and its indexes", () => {
    const sql = fs.readFileSync(path.join(ROOT, "server/db/prisma/migrations/20261204000000_add_sms_rate_limits/migration.sql"), "utf8");
    const statements = sql.split("\n").filter((l) => l.trim() && !l.trim().startsWith("--")).join("\n").split(";").map((s) => s.trim()).filter(Boolean);
    expect(statements).toHaveLength(3);
    expect(statements[0]).toMatch(/^CREATE TABLE IF NOT EXISTS "sms_rate_limits"/);
    expect(statements[1]).toMatch(/^CREATE INDEX IF NOT EXISTS "idx_sms_rate_limits_lookup" ON "sms_rate_limits"/);
    expect(statements[2]).toMatch(/^CREATE INDEX IF NOT EXISTS "idx_sms_rate_limits_created" ON "sms_rate_limits"/);
    expect(sql).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|ALTER)\b/i);
    expect(sql).not.toMatch(/"phone"\s/); // no plain-number column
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
