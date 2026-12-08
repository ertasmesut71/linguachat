const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * Profile: set / change password.
 *
 *   POST /api/users/me/password/otp   SMS-only accounts: code to own phone
 *   POST /api/users/me/password       { newPassword } + { currentPassword } | { otpCode }
 *
 * Every other session is revoked (token_version + 1); the calling device gets a
 * fresh access token and refresh cookie with the new version.
 */

const PHONE = "+90 555 620 0001";

function advanceClock(ms) {
  const realNow = Date.now.bind(Date);
  return jest.spyOn(Date, "now").mockImplementation(() => realNow() + ms);
}

const auth = (t) => ({ Authorization: `Bearer ${t}` });

async function registerEmail(app) {
  const res = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: "pw@change.io", password: "oldpassword1", displayName: "Pw", primaryLang: "en" });
  expect(res.status).toBe(201);
  return { token: res.body.data.accessToken, user: res.body.data.user, cookie: res.headers["set-cookie"] };
}

async function registerSmsOnly(app) {
  const code = (await request(app).post("/api/auth/otp/request").send({ phone: PHONE, purpose: "signup" })).body.data.dev.code;
  const res = await request(app).post("/api/auth/otp/verify").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, phone: PHONE, code, purpose: "signup", displayName: "Sms Only" });
  expect(res.status).toBe(201);
  return { token: res.body.data.accessToken, user: res.body.data.user };
}

describe("Change password (account with a password)", () => {
  let app, store;
  beforeEach(() => { ({ app, store } = buildApp()); });

  test("missing / wrong current password, same password and short password are refused; password unchanged", async () => {
    const a = await registerEmail(app);
    const post = (body) => request(app).post("/api/users/me/password").set(auth(a.token)).send(body);

    expect((await post({ newPassword: "newpassword1" })).status).toBe(400);
    expect((await post({ currentPassword: "wrong-pass1", newPassword: "newpassword1" })).status).toBe(403);
    expect((await post({ currentPassword: "oldpassword1", newPassword: "oldpassword1" })).status).toBe(400);
    expect((await post({ currentPassword: "oldpassword1", newPassword: "short" })).status).toBe(400);

    expect(store._raw.users.get(a.user.id).passwordChangedAt).toBeFalsy();
    expect((await request(app).post("/api/auth/login").send({ identifier: "pw@change.io", password: "oldpassword1" })).status).toBe(200);
  });

  test("success: new token + refresh cookie work for this device; old token and old refresh cookie are revoked; 4002 published", async () => {
    const a = await registerEmail(app);
    const pubsub = require("../../server/utils/pubsub");
    const events = [];
    pubsub.subscribe("ws:force-logout", (m) => events.push(m));

    // No clock trick: old and new tokens are from the same second — only the version differs.
    const res = await request(app).post("/api/users/me/password").set(auth(a.token)).send({ currentPassword: "oldpassword1", newPassword: "newpassword1" });
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBeTruthy();
    expect(res.body.data.user.hasPassword).toBe(true);
    expect(res.body.data.user).not.toHaveProperty("passwordHash");
    const { verifyToken } = require("../../server/utils/jwt");
    expect(verifyToken(res.body.data.accessToken).tv).toBe(1);
    const newCookie = res.headers["set-cookie"];
    expect((newCookie || []).some((c) => c.startsWith("refreshToken="))).toBe(true);

    expect((await request(app).get("/api/auth/me").set(auth(res.body.data.accessToken))).status).toBe(200);
    expect((await request(app).get("/api/auth/me").set(auth(a.token))).status).toBe(401);
    expect((await request(app).post("/api/auth/refresh").set("Cookie", a.cookie)).status).toBe(401);
    expect((await request(app).post("/api/auth/refresh").set("Cookie", newCookie)).status).toBe(200);
    expect(events).toContainEqual(expect.objectContaining({ userId: a.user.id, code: 4002 }));

    expect((await request(app).post("/api/auth/login").send({ identifier: "pw@change.io", password: "newpassword1" })).status).toBe(200);
    expect((await request(app).post("/api/auth/login").send({ identifier: "pw@change.io", password: "oldpassword1" })).status).toBe(401);
  });

  test("a pending email reset link is void after the change", async () => {
    const a = await registerEmail(app);
    const mailToken = (await request(app).post("/api/auth/request-password-reset").send({ email: "pw@change.io" })).body.dev.token;
    expect((await request(app).post("/api/users/me/password").set(auth(a.token)).send({ currentPassword: "oldpassword1", newPassword: "newpassword1" })).status).toBe(200);
    expect((await request(app).post("/api/auth/reset-password").send({ token: mailToken, newPassword: "hijacked-pass1" })).status).toBe(400);
  });

  test("/me/password/otp is refused for an account that already has a password", async () => {
    const a = await registerEmail(app);
    expect((await request(app).post("/api/users/me/password/otp").set(auth(a.token))).status).toBe(400);
  });
});

describe("Refresh-token reuse detection vs. password change", () => {
  let app;
  beforeEach(() => { ({ app } = buildApp()); });

  test("an old device refreshing after an SMS reset does NOT kill the session created after the reset", async () => {
    const reg = await request(app).post("/api/auth/register").send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, phoneNumber: PHONE, password: "oldpassword1", displayName: "Two Devices", primaryLang: "en" });
    const oldDeviceCookie = reg.headers["set-cookie"];
    expect((await request(app).post("/api/auth/password-reset/sms/request").send({ phone: PHONE })).status).toBe(200);
    await require("../../server/modules/auth/auth.service")._flushBackgroundForTests();
    const code = require("../../server/db/store")._raw.otpCodes.filter((o) => o.purpose === "reset_password").pop().code;

    expect((await request(app).post("/api/auth/password-reset/sms/confirm").send({ phone: PHONE, code, newPassword: "newpassword1" })).status).toBe(200);
    const li = await request(app).post("/api/auth/login").send({ identifier: PHONE, password: "newpassword1" });
    const newDeviceCookie = li.headers["set-cookie"];

    expect((await request(app).post("/api/auth/refresh").set("Cookie", oldDeviceCookie)).status).toBe(401);
    expect((await request(app).post("/api/auth/refresh").set("Cookie", newDeviceCookie)).status).toBe(200);
  });

  test("genuine reuse (same refresh token twice, no password change) still revokes every refresh token", async () => {
    const a = await registerEmail(app);
    // Move to a later second: a refresh JWT minted in the same second with the
    // same payload would be byte-identical to the old one.
    const clock = advanceClock(2000);
    try {
      const first = await request(app).post("/api/auth/refresh").set("Cookie", a.cookie);
      expect(first.status).toBe(200);
      const rotatedCookie = first.headers["set-cookie"];
      expect((await request(app).post("/api/auth/refresh").set("Cookie", a.cookie)).status).toBe(401); // reuse
      expect((await request(app).post("/api/auth/refresh").set("Cookie", rotatedCookie)).status).toBe(401); // all revoked
    } finally {
      clock.mockRestore();
    }
  });
});

describe("real store.changePasswordAndRevokeSessions (Prisma stubbed)", () => {
  test("one $transaction: new hash + token_version increment, refresh tokens revoked, reset links consumed", async () => {
    const store = jest.requireActual("../../server/db/store");
    const calls = [];
    const rec = (name, result) => jest.fn(async (args) => { calls.push([name, args]); return result; });
    const tx = {
      user: { update: rec("user.update", { id: "u1", passwordHash: "h", tokenVersion: 3 }) },
      refreshToken: { updateMany: rec("refreshToken.updateMany", { count: 2 }) },
      passwordResetToken: { updateMany: rec("passwordResetToken.updateMany", { count: 1 }) },
    };
    const saved = store.prisma.$transaction;
    let txCount = 0;
    store.prisma.$transaction = async (fn) => { txCount++; return fn(tx); };
    try {
      const out = await store.changePasswordAndRevokeSessions("u1", "new-hash");
      expect(txCount).toBe(1);
      expect(out.tokenVersion).toBe(3);
      expect(out).not.toHaveProperty("passwordHash");
      const upd = calls.find((c) => c[0] === "user.update")[1];
      expect(upd.where).toEqual({ id: "u1" });
      expect(upd.data).toMatchObject({ passwordHash: "new-hash", tokenVersion: { increment: 1 } });
      expect(calls.find((c) => c[0] === "refreshToken.updateMany")[1]).toEqual({ where: { userId: "u1" }, data: { revoked: true } });
      expect(calls.find((c) => c[0] === "passwordResetToken.updateMany")[1].where).toEqual({ userId: "u1", consumedAt: null });
    } finally {
      store.prisma.$transaction = saved;
    }
  });

  test("account deletion: an old token is rejected right away (same second)", async () => {
    const { app } = buildApp();
    const a = await registerEmail(app);
    expect((await request(app).post("/api/users/me/delete").set(auth(a.token)).send({ password: "oldpassword1", confirm: true })).status).toBe(200);
    expect((await request(app).get("/api/auth/me").set(auth(a.token))).status).toBe(401);
  });
});

describe("Set password (SMS-only account)", () => {
  let app, store;
  beforeEach(() => { ({ app, store } = buildApp()); });

  test("code goes to own phone; missing / wrong code refused; right code sets the password; phone+password login works", async () => {
    const s = await registerSmsOnly(app);
    expect(s.user.hasPassword).toBe(false);

    const sent = await request(app).post("/api/users/me/password/otp").set(auth(s.token));
    expect(sent.status).toBe(200);
    expect(sent.body.data).not.toHaveProperty("phone");
    const code = sent.body.data.dev.code;
    expect(store._raw.otpCodes.some((o) => o.purpose === "set_password" && o.phone === "905556200001")).toBe(true);

    const post = (body) => request(app).post("/api/users/me/password").set(auth(s.token)).send(body);
    expect((await post({ newPassword: "firstpassword1" })).status).toBe(400);
    expect((await post({ otpCode: code === "000000" ? "111111" : "000000", newPassword: "firstpassword1" })).status).toBe(400);
    expect(store._raw.users.get(s.user.id).passwordHash).toBeFalsy();

    const ok = await post({ otpCode: code, newPassword: "firstpassword1" });
    expect(ok.status).toBe(200);
    expect(ok.body.data.user.hasPassword).toBe(true);

    const li = await request(app).post("/api/auth/login").send({ identifier: PHONE, password: "firstpassword1" });
    expect(li.status).toBe(200);
  });

  test("purposes are isolated: public /auth/otp/request rejects set_password; a login code cannot set the password", async () => {
    const s = await registerSmsOnly(app);
    expect((await request(app).post("/api/auth/otp/request").send({ phone: PHONE, purpose: "set_password" })).status).toBe(400);
    const loginCode = (await request(app).post("/api/auth/otp/request").send({ phone: PHONE, purpose: "login" })).body.data.dev.code;
    const res = await request(app).post("/api/users/me/password").set(auth(s.token)).send({ otpCode: loginCode, newPassword: "firstpassword1" });
    expect(res.status).toBe(400);
  });
});
