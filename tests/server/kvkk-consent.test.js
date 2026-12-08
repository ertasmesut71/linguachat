const fs = require("fs");
const path = require("path");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");
const { KVKK_VERSION } = require("../../server/utils/kvkk");

/**
 * KVKK consent is recorded server-side on every signup path:
 *   - email + password   (POST /api/auth/register)
 *   - phone + password   (POST /api/auth/register)
 *   - SMS OTP signup     (POST /api/auth/otp/verify, purpose "signup")
 * Without kvkkAccepted === true the server answers 400 and creates no user.
 * On success users.kvkk_accepted_at = now and users.kvkk_version = KVKK_VERSION.
 */

const ROOT = path.resolve(__dirname, "../..");

function expectConsentRecorded(user, before, after) {
  expect(user.kvkkVersion).toBe(KVKK_VERSION);
  expect(typeof user.kvkkAcceptedAt).toBe("string");
  const t = Date.parse(user.kvkkAcceptedAt);
  expect(t).toBeGreaterThanOrEqual(before);
  expect(t).toBeLessThanOrEqual(after);
}

async function requestSignupCode(app, phone) {
  const res = await request(app).post("/api/auth/otp/request").send({ phone, purpose: "signup" });
  expect(res.status).toBe(200);
  return res.body.data.dev.code;
}

describe("KVKK consent on signup (HTTP)", () => {
  let app;

  beforeEach(() => {
    ({ app } = buildApp());
  });

  // ─── Email + password ───

  test.each([
    ["missing", {}],
    ["false", { kvkkAccepted: false }],
    ["the string \"true\"", { kvkkAccepted: "true" }],
    ["the number 1", { kvkkAccepted: 1 }],
  ])("email signup with kvkkAccepted %s → 400 and no account", async (_label, extra) => {
    const res = await request(app).post("/api/auth/register").send({
      email: "nokvkk@t.io", password: "verysecure123", displayName: "No Consent", ...extra,
    });
    expect(res.status).toBe(400);
    expect(res.body.details.map((d) => d.field)).toContain("kvkkAccepted");

    const login = await request(app).post("/api/auth/login").send({
      identifier: "nokvkk@t.io", password: "verysecure123",
    });
    expect(login.status).toBe(401);
  });

  test("email signup with kvkkAccepted true → 201, consent time and version recorded, /auth/me returns them", async () => {
    const before = Date.now();
    const res = await request(app).post("/api/auth/register").send({
      email: "consent@t.io", password: "verysecure123", displayName: "Consent", kvkkAccepted: true, termsAccepted: true, ageConfirmed: true,
    });
    const after = Date.now();
    expect(res.status).toBe(201);
    expectConsentRecorded(res.body.data.user, before, after);

    const me = await request(app).get("/api/auth/me")
      .set("Authorization", `Bearer ${res.body.data.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.data.user.kvkkAcceptedAt).toBe(res.body.data.user.kvkkAcceptedAt);
    expect(me.body.data.user.kvkkVersion).toBe(KVKK_VERSION);
  });

  // ─── Phone + password ───

  test("phone signup without kvkkAccepted → 400 and no account", async () => {
    const res = await request(app).post("/api/auth/register").send({
      phoneNumber: "+90 555 700 1000", password: "verysecure123", displayName: "No Consent",
    });
    expect(res.status).toBe(400);
    const login = await request(app).post("/api/auth/login").send({
      identifier: "+90 555 700 1000", password: "verysecure123",
    });
    expect(login.status).toBe(401);
  });

  test("phone signup with kvkkAccepted true → 201 and consent recorded", async () => {
    const before = Date.now();
    const res = await request(app).post("/api/auth/register").send({
      phoneNumber: "+90 555 700 2000", password: "verysecure123", displayName: "Phone", kvkkAccepted: true, termsAccepted: true, ageConfirmed: true,
    });
    const after = Date.now();
    expect(res.status).toBe(201);
    expectConsentRecorded(res.body.data.user, before, after);
  });

  // ─── SMS OTP signup ───

  test("SMS signup without consent → 400 and the code is NOT consumed; retry with consent → 201", async () => {
    const phone = "+90 555 700 3000";
    const code = await requestSignupCode(app, phone);

    const denied = await request(app).post("/api/auth/otp/verify").send({
      phone, code, purpose: "signup", displayName: "SMS User",
    });
    expect(denied.status).toBe(400);
    expect(denied.body.details.map((d) => d.field)).toContain("kvkkAccepted");

    const before = Date.now();
    const ok = await request(app).post("/api/auth/otp/verify").send({
      phone, code, purpose: "signup", displayName: "SMS User", kvkkAccepted: true, termsAccepted: true, ageConfirmed: true,
    });
    const after = Date.now();
    expect(ok.status).toBe(201);
    expect(ok.body.data.signupCompleted).toBe(true);
    expectConsentRecorded(ok.body.data.user, before, after);
  });

  test("SMS signup with kvkkAccepted false → 400", async () => {
    const phone = "+90 555 700 4000";
    const code = await requestSignupCode(app, phone);
    const res = await request(app).post("/api/auth/otp/verify").send({
      phone, code, purpose: "signup", displayName: "SMS User", kvkkAccepted: false,
    });
    expect(res.status).toBe(400);
  });

  // ─── Non-signup OTP purposes are unaffected ───

  test("OTP login and phone verify do not require kvkkAccepted", async () => {
    const phone = "+90 555 700 5000";
    await request(app).post("/api/auth/register").send({
      phoneNumber: phone, password: "verysecure123", displayName: "Existing", kvkkAccepted: true, termsAccepted: true, ageConfirmed: true,
    });

    const loginCode = (await request(app).post("/api/auth/otp/request").send({ phone, purpose: "login" })).body.data.dev.code;
    const login = await request(app).post("/api/auth/otp/verify").send({ phone, code: loginCode, purpose: "login" });
    expect(login.status).toBe(200);
    expect(login.body.data.loginCompleted).toBe(true);

    const verifyCode = (await request(app).post("/api/auth/otp/request").send({ phone, purpose: "verify" })).body.data.dev.code;
    const verify = await request(app).post("/api/auth/otp/verify").send({ phone, code: verifyCode, purpose: "verify" });
    expect(verify.status).toBe(200);
    expect(verify.body.data.verified).toBe(true);
  });

  // ─── Privacy ───

  test("another user's profile does not expose kvkkAcceptedAt / kvkkVersion", async () => {
    const a = await request(app).post("/api/auth/register").send({
      email: "a@kvkk.io", password: "verysecure123", displayName: "A", kvkkAccepted: true, termsAccepted: true, ageConfirmed: true,
    });
    const b = await request(app).post("/api/auth/register").send({
      email: "b@kvkk.io", password: "verysecure123", displayName: "B", kvkkAccepted: true, termsAccepted: true, ageConfirmed: true,
    });
    const res = await request(app).get(`/api/users/${b.body.data.user.id}`)
      .set("Authorization", `Bearer ${a.body.data.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.user).not.toHaveProperty("kvkkAcceptedAt");
    expect(res.body.data.user).not.toHaveProperty("kvkkVersion");
  });
});

describe("KVKK consent: units", () => {
  test("authService.register refuses without kvkkAccepted === true (second guard behind the schema)", async () => {
    const { buildApp: build } = require("../helpers/buildApp");
    build(); // installs the in-memory store mock
    const authService = require("../../server/modules/auth/auth.service");
    await expect(authService.register({
      email: "svc@t.io", password: "verysecure123", displayName: "Svc",
    })).rejects.toMatchObject({ statusCode: 400 });
    await expect(authService.register({
      email: "svc@t.io", password: "verysecure123", displayName: "Svc", kvkkAccepted: "true",
    })).rejects.toMatchObject({ statusCode: 400 });
  });

  test("publicUser strips kvkkAcceptedAt and kvkkVersion", () => {
    const { publicUser } = require("../../server/utils/publicUser");
    const pub = publicUser({ id: "1", displayName: "X", kvkkAcceptedAt: "2026-11-29T00:00:00.000Z", kvkkVersion: "2026-11" });
    expect(pub).not.toHaveProperty("kvkkAcceptedAt");
    expect(pub).not.toHaveProperty("kvkkVersion");
    expect(pub.displayName).toBe("X");
  });

  test("real store.createUser passes kvkkAcceptedAt / kvkkVersion to Prisma (null when absent)", async () => {
    const store = jest.requireActual("../../server/db/store");
    const saved = store.prisma.user.create;
    const create = jest.fn().mockImplementation(async ({ data }) => ({ id: "u1", ...data }));
    store.prisma.user.create = create;
    try {
      const at = new Date("2026-11-29T10:00:00Z");
      await store.createUser({ email: "x@t.io", displayName: "X", kvkkAcceptedAt: at, kvkkVersion: KVKK_VERSION });
      expect(create.mock.calls[0][0].data).toMatchObject({ kvkkAcceptedAt: at, kvkkVersion: KVKK_VERSION });

      await store.createUser({ email: "y@t.io", displayName: "Y" });
      expect(create.mock.calls[1][0].data).toMatchObject({ kvkkAcceptedAt: null, kvkkVersion: null });
    } finally {
      store.prisma.user.create = saved;
    }
  });

  test("KVKK_VERSION matches 'Son güncelleme' on KvkkPage.jsx", () => {
    const MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
    const page = fs.readFileSync(path.join(ROOT, "client/src/pages/KvkkPage.jsx"), "utf8");
    const m = /Son güncelleme: (\S+) (\d{4})/.exec(page);
    expect(m).not.toBeNull();
    const month = String(MONTHS.indexOf(m[1]) + 1).padStart(2, "0");
    expect(`${m[2]}-${month}`).toBe(KVKK_VERSION);
  });
});

describe("KVKK consent: migration is non-destructive", () => {
  const sql = fs.readFileSync(
    path.join(ROOT, "server/db/prisma/migrations/20261129000000_add_kvkk_consent/migration.sql"), "utf8",
  );
  const statements = sql.split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("--"))
    .join("\n").split(";").map((s) => s.trim()).filter(Boolean);

  test("only nullable ADD COLUMN IF NOT EXISTS on users", () => {
    expect(statements).toEqual([
      'ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kvkk_accepted_at" TIMESTAMPTZ',
      'ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kvkk_version" TEXT',
    ]);
    expect(statements.join("\n")).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|NOT NULL|DEFAULT)\b/i);
  });

  test("schema.prisma declares both columns as optional", () => {
    const schema = fs.readFileSync(path.join(ROOT, "server/db/prisma/schema.prisma"), "utf8");
    expect(schema).toMatch(/kvkkAcceptedAt\s+DateTime\?\s+@map\("kvkk_accepted_at"\)/);
    expect(schema).toMatch(/kvkkVersion\s+String\?\s+@map\("kvkk_version"\)/);
  });
});
