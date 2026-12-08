const fs = require("fs");
const path = require("path");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");
const { TERMS_VERSION, termsRequired } = require("../../server/utils/terms");

/**
 * Terms of Use (/terms) and the 18+ confirmation.
 * - Signup (email, phone, SMS) needs termsAccepted === true and ageConfirmed === true
 *   next to the KVKK consent; users.terms_accepted_at / terms_version are recorded.
 * - The own user record carries termsRequired: true when the stored version is not
 *   the current one (existing accounts, or after a version change). The client then
 *   shows only the acceptance screen until POST /api/users/me/terms succeeds.
 */

const ROOT = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const ALL = { kvkkAccepted: true, termsAccepted: true, ageConfirmed: true };

describe("Terms of Use and 18+ on signup", () => {
  let app;
  beforeEach(() => { ({ app } = buildApp()); });

  test.each([
    ["terms missing", { kvkkAccepted: true, ageConfirmed: true }, "termsAccepted"],
    ["terms false", { kvkkAccepted: true, termsAccepted: false, ageConfirmed: true }, "termsAccepted"],
    ["age missing", { kvkkAccepted: true, termsAccepted: true }, "ageConfirmed"],
    ["age as the string \"true\"", { kvkkAccepted: true, termsAccepted: true, ageConfirmed: "true" }, "ageConfirmed"],
  ])("email signup with %s → 400 and no account", async (_l, consents, field) => {
    const res = await request(app).post("/api/auth/register").send({
      email: "noterms@t.io", password: "verysecure123", displayName: "No Terms", ...consents,
    });
    expect(res.status).toBe(400);
    expect(res.body.details.map((d) => d.field)).toContain(field);
    const login = await request(app).post("/api/auth/login").send({ identifier: "noterms@t.io", password: "verysecure123" });
    expect(login.status).toBe(401);
  });

  test("all three accepted → 201; acceptance time and version recorded; termsRequired false", async () => {
    const before = Date.now();
    const res = await request(app).post("/api/auth/register").send({
      email: "terms@t.io", password: "verysecure123", displayName: "Terms", ...ALL,
    });
    expect(res.status).toBe(201);
    const u = res.body.data.user;
    expect(u.termsVersion).toBe(TERMS_VERSION);
    expect(Date.parse(u.termsAcceptedAt)).toBeGreaterThanOrEqual(before);
    expect(u.termsRequired).toBe(false);
  });

  test("SMS signup without terms or age → 400 (code not consumed); with all → 201", async () => {
    const phone = "+90 555 710 3000";
    const otp = await request(app).post("/api/auth/otp/request").send({ phone, purpose: "signup" });
    const code = otp.body.data.dev.code;

    const noAge = await request(app).post("/api/auth/otp/verify").send({
      phone, code, purpose: "signup", displayName: "SMS", kvkkAccepted: true, termsAccepted: true,
    });
    expect(noAge.status).toBe(400);
    expect(noAge.body.details.map((d) => d.field)).toContain("ageConfirmed");

    const noTerms = await request(app).post("/api/auth/otp/verify").send({
      phone, code, purpose: "signup", displayName: "SMS", kvkkAccepted: true, ageConfirmed: true,
    });
    expect(noTerms.status).toBe(400);
    expect(noTerms.body.details.map((d) => d.field)).toContain("termsAccepted");

    const ok = await request(app).post("/api/auth/otp/verify").send({ phone, code, purpose: "signup", displayName: "SMS", ...ALL });
    expect(ok.status).toBe(201);
    expect(ok.body.data.user.termsVersion).toBe(TERMS_VERSION);
    expect(ok.body.data.user.termsRequired).toBe(false);
  });

  test("authService.register refuses without terms or age (second guard behind the schema)", async () => {
    const authService = require("../../server/modules/auth/auth.service");
    await expect(authService.register({ email: "s1@t.io", password: "verysecure123", displayName: "S", kvkkAccepted: true, ageConfirmed: true }))
      .rejects.toMatchObject({ statusCode: 400 });
    await expect(authService.register({ email: "s2@t.io", password: "verysecure123", displayName: "S", kvkkAccepted: true, termsAccepted: true }))
      .rejects.toMatchObject({ statusCode: 400 });
  });
});

describe("Existing accounts are asked on their next sign-in", () => {
  let app, store;
  beforeEach(() => { ({ app, store } = buildApp()); });

  async function existingUser(termsVersion) {
    const res = await request(app).post("/api/auth/register").send({
      email: `old${termsVersion || "none"}@t.io`, password: "verysecure123", displayName: "Old", ...ALL,
    });
    await store.updateUser(res.body.data.user.id, { termsVersion, termsAcceptedAt: termsVersion ? new Date() : null });
    return res.body.data.user;
  }

  test.each([["never accepted (null)", null], ["an older version", "2025-01"]])(
    "%s → login and /auth/me say termsRequired; accepting clears it", async (_l, version) => {
      const u = await existingUser(version);
      const login = await request(app).post("/api/auth/login").send({ identifier: u.email, password: "verysecure123" });
      expect(login.status).toBe(200);
      expect(login.body.data.user.termsRequired).toBe(true);
      const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };

      const me = await request(app).get("/api/auth/me").set(auth);
      expect(me.body.data.user.termsRequired).toBe(true);

      // Both boxes are required here too.
      const noAge = await request(app).post("/api/users/me/terms").set(auth).send({ termsAccepted: true });
      expect(noAge.status).toBe(400);
      const noTerms = await request(app).post("/api/users/me/terms").set(auth).send({ ageConfirmed: true });
      expect(noTerms.status).toBe(400);
      expect((await request(app).get("/api/auth/me").set(auth)).body.data.user.termsRequired).toBe(true);

      const ok = await request(app).post("/api/users/me/terms").set(auth).send({ termsAccepted: true, ageConfirmed: true });
      expect(ok.status).toBe(200);
      expect(ok.body.data.user.termsRequired).toBe(false);
      expect(ok.body.data.user.termsVersion).toBe(TERMS_VERSION);

      const after = await request(app).get("/api/auth/me").set(auth);
      expect(after.body.data.user.termsRequired).toBe(false);
      expect(after.body.data.user.termsAcceptedAt).toBeTruthy();
    });

  test("accepting needs a signed-in user", async () => {
    const res = await request(app).post("/api/users/me/terms").send({ termsAccepted: true, ageConfirmed: true });
    expect(res.status).toBe(401);
  });

  test("a new version asks everyone again", () => {
    expect(termsRequired({ termsVersion: TERMS_VERSION })).toBe(false);
    expect(termsRequired({ termsVersion: "2026-11" })).toBe(true);
    expect(termsRequired({ termsVersion: null })).toBe(true);
  });

  test("other users never see someone's terms fields", () => {
    const { publicUser } = require("../../server/utils/publicUser");
    const pub = publicUser({ id: "1", displayName: "X", termsAcceptedAt: "2026-12-10T00:00:00.000Z", termsVersion: "2026-12", termsRequired: false });
    expect(pub).not.toHaveProperty("termsAcceptedAt");
    expect(pub).not.toHaveProperty("termsVersion");
    expect(pub).not.toHaveProperty("termsRequired");
  });
});

describe("Migration and schema", () => {
  const dir = path.join(ROOT, "server/db/prisma/migrations/20261210000000_add_terms_acceptance");
  const sql = fs.readFileSync(path.join(dir, "migration.sql"), "utf8");
  const statements = sql.split("\n").filter((l) => l.trim() && !l.trim().startsWith("--"));

  test("only adds two nullable columns (no DROP, data change or default)", () => {
    expect(statements).toEqual([
      'ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "terms_accepted_at" TIMESTAMPTZ;',
      'ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "terms_version" TEXT;',
    ]);
    expect(statements.join("\n")).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|NOT NULL|DEFAULT)\b/i);
  });

  test("schema.prisma maps both fields", () => {
    const schema = read("server/db/prisma/schema.prisma");
    expect(schema).toMatch(/termsAcceptedAt\s+DateTime\?\s+@map\("terms_accepted_at"\)/);
    expect(schema).toMatch(/termsVersion\s+String\?\s+@map\("terms_version"\)/);
  });

  test("real store.createUser passes the terms fields to Prisma (null when absent)", async () => {
    const store = jest.requireActual("../../server/db/store");
    const saved = store.prisma.user.create;
    const create = jest.fn().mockImplementation(async ({ data }) => ({ id: "u1", ...data }));
    store.prisma.user.create = create;
    try {
      const at = new Date("2026-12-10T10:00:00Z");
      await store.createUser({ email: "x@t.io", displayName: "X", termsAcceptedAt: at, termsVersion: TERMS_VERSION });
      expect(create.mock.calls[0][0].data).toMatchObject({ termsAcceptedAt: at, termsVersion: TERMS_VERSION });
      await store.createUser({ email: "y@t.io", displayName: "Y" });
      expect(create.mock.calls[1][0].data).toMatchObject({ termsAcceptedAt: null, termsVersion: null });
    } finally {
      store.prisma.user.create = saved;
    }
  });
});

describe("Client (source-level)", () => {
  const app = read("client/src/App.jsx");
  const register = read("client/src/pages/RegisterPage.jsx");
  const content = read("client/src/legal/termsContent.js");

  test("/terms is a public route; the app is replaced by the acceptance screen while terms are required", () => {
    expect(app).toContain('<Route path="/terms" element={<TermsPage />} />');
    expect(app).toContain("const needsTerms = user?.termsRequired === true;");
    expect(app).toContain('<Route path="/*" element={needsTerms ? <TermsGate /> :');
    expect(app).toContain('<Route path="/profile" element={needsTerms ? <TermsGate /> :');
    expect(app).toContain("if (user && !needsTerms) { initSocket(); fetchChats(); }");
  });

  test("the acceptance screen needs both boxes and posts to /users/me/terms", () => {
    const gate = read("client/src/components/TermsGate.jsx");
    expect(gate).toContain('api.post("/users/me/terms", { termsAccepted, ageConfirmed })');
    expect(gate).toContain("disabled={saving || !termsAccepted || !ageConfirmed}");
  });

  test("sign-up has KVKK, terms and 18+ boxes in both forms; all three are required", () => {
    expect(register).toContain("const allConsents = kvkkAccepted && termsAccepted && ageConfirmed;");
    expect(register).toContain('{consentBoxes("sms")}');
    expect(register).toContain('{consentBoxes("pw")}');
    expect(register).toContain("!allConsents}");
    expect(register).toContain('href="/terms"');
  });

  test("client text version equals the server version; TR and EN cover the same sections", () => {
    expect(content).toContain(`export const TERMS_VERSION = "${TERMS_VERSION}";`);
    const count = (lang) => (content.split(`\n  ${lang}: {`)[1].split("\n  },")[0].match(/\{ h: "/g) || []).length;
    expect(count("tr")).toBe(13);
    expect(count("en")).toBe(13);
    for (const slot of ["{pricing}", "{kvkk}", "{company}", "{email}"]) expect(content).toContain(slot);
  });
});

describe("Server enforcement: 403 TERMS_REQUIRED until the current terms are accepted", () => {
  const { isTermsExempt } = require("../../server/utils/terms");
  let app, store;
  beforeEach(() => { ({ app, store } = buildApp()); });

  async function userWithTerms(termsVersion, email = `gate${termsVersion || "none"}@t.io`) {
    const agent = request.agent(app);
    const reg = await agent.post("/api/auth/register").send({ email, password: "verysecure123", displayName: "Gate", ...ALL });
    await store.updateUser(reg.body.data.user.id, { termsVersion, termsAcceptedAt: termsVersion ? new Date() : null });
    return { agent, id: reg.body.data.user.id, auth: { Authorization: `Bearer ${reg.body.data.accessToken}` } };
  }

  test.each([["never accepted", null], ["an older version", "2025-01"]])("%s → app requests get 403 TERMS_REQUIRED", async (_l, version) => {
    const { auth, id } = await userWithTerms(version);
    for (const [method, url, body] of [
      ["get", "/api/chats"],
      ["get", "/api/users/me/profile"],
      ["patch", "/api/users/me/profile", { displayName: "X" }],
      ["get", "/api/usage/me"],
      ["get", "/api/users/search?q=a"],
    ]) {
      const res = await request(app)[method](url).set(auth).send(body);
      expect([url, res.status, res.body.code]).toEqual([url, 403, "TERMS_REQUIRED"]);
    }
    // Token in the query string (media links) is blocked the same way.
    const token = auth.Authorization.slice(7);
    const media = await request(app).get(`/api/media/00000000-0000-0000-0000-000000000000?token=${token}`);
    expect([media.status, media.body.code]).toEqual([403, "TERMS_REQUIRED"]);
    expect(store._raw.users.get(id).displayName).toBe("Gate"); // the blocked PATCH changed nothing
  });

  test("exempt: own record, accepting, sign-out, account deletion, token refresh, plan data", async () => {
    const { agent, auth } = await userWithTerms(null);
    expect((await request(app).get("/api/auth/me").set(auth)).status).toBe(200);
    expect((await request(app).get("/api/usage/plans")).status).toBe(200);

    const del = await request(app).post("/api/users/me/delete").set(auth).send({ password: "wrong-password", confirm: true });
    // Reaches the deletion handler: a wrong password is its own 403 "Incorrect password".
    expect(del.body.code).not.toBe("TERMS_REQUIRED");
    expect(del.body.message || del.body.error).toMatch(/Incorrect password/);
    const delOtp = await request(app).post("/api/users/me/delete/otp").set(auth).send({});
    expect(delOtp.body.code).not.toBe("TERMS_REQUIRED");

    const refresh = await agent.post("/api/auth/refresh");
    expect(refresh.status).toBe(200);

    const accepted = await request(app).post("/api/users/me/terms").set(auth).send({ termsAccepted: true, ageConfirmed: true });
    expect(accepted.status).toBe(200);
    expect((await request(app).get("/api/chats").set(auth)).status).toBe(200);

    expect((await request(app).post("/api/auth/logout").set(auth)).status).toBe(200);
  });

  test("sign-out works while the terms are still not accepted", async () => {
    const { auth } = await userWithTerms(null);
    expect((await request(app).post("/api/auth/logout").set(auth)).status).toBe(200);
  });

  test("the exempt list matches method + path only (query and trailing slash ignored)", () => {
    expect(isTermsExempt("GET", "/api/auth/me?x=1")).toBe(true);
    expect(isTermsExempt("post", "/api/users/me/terms/")).toBe(true);
    expect(isTermsExempt("GET", "/api/users/me/terms")).toBe(false);
    expect(isTermsExempt("POST", "/api/users/me/profile")).toBe(false);
    expect(isTermsExempt("GET", "/api/auth/me/extra")).toBe(false);
  });

  test("only the interface language may be saved before accepting; any other profile field is blocked", async () => {
    const { auth, id } = await userWithTerms(null);
    const lang = await request(app).patch("/api/users/me/profile").set(auth).send({ uiLang: "en" });
    expect(lang.status).toBe(200);
    expect(store._raw.users.get(id).uiLang).toBe("en");
    for (const body of [{ uiLang: "tr", displayName: "X" }, { displayName: "X" }, { bio: "x" }, {}]) {
      const res = await request(app).patch("/api/users/me/profile").set(auth).send(body);
      expect([JSON.stringify(body), res.status, res.body.code]).toEqual([JSON.stringify(body), 403, "TERMS_REQUIRED"]);
    }
    expect(store._raw.users.get(id)).toMatchObject({ uiLang: "en", displayName: "Gate" });
    expect(isTermsExempt("PATCH", "/api/users/me/profile", { uiLang: "en" })).toBe(true);
    expect(isTermsExempt("PATCH", "/api/users/me/profile")).toBe(false);
    expect(isTermsExempt("PATCH", "/api/users/me/profile", ["uiLang"])).toBe(false);
    expect(isTermsExempt("PUT", "/api/users/me/profile", { uiLang: "en" })).toBe(false);
    expect(isTermsExempt("PATCH", "/api/users/me/status", { uiLang: "en" })).toBe(false);
  });
});

describe("Server enforcement: WebSocket", () => {
  const http = require("http");
  const WebSocket = require("ws");
  const { createMemoryStore } = require("../helpers/buildApp");
  let httpServer, wsAddress, store, signAccessToken;

  beforeEach(async () => {
    jest.resetModules();
    store = createMemoryStore();
    jest.doMock(path.resolve(__dirname, "../../server/db/store.js"), () => store, { virtual: false });
    ({ signAccessToken } = require("../../server/utils/jwt"));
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
    const events = [];
    ws.on("message", (raw) => events.push(JSON.parse(raw.toString())));
    const closed = new Promise((resolve) => ws.on("close", (code) => resolve(code)));
    const opened = new Promise((resolve, reject) => { ws.on("open", resolve); ws.on("error", reject); });
    return { ws, events, opened, closed };
  }

  test.each([["never accepted", null], ["an older version", "2025-01"]])("%s → error TERMS_REQUIRED (403), closed with 4005", async (_l, version) => {
    const u = await store.createUser({ email: "w@ws.io", passwordHash: "x", displayName: "W", termsVersion: version });
    const s = connect(u.id);
    expect(await s.closed).toBe(4005);
    const err = s.events.find((e) => e.event === "error");
    expect(err.payload).toMatchObject({ status: 403, code: "TERMS_REQUIRED" });
    expect(s.events.some((e) => e.event === "presence:init")).toBe(false);
  });

  test("current terms accepted → the socket opens", async () => {
    const u = await store.createUser({ email: "ok@ws.io", passwordHash: "x", displayName: "Ok", termsVersion: TERMS_VERSION });
    const s = connect(u.id);
    await s.opened;
    expect(s.ws.readyState).toBe(WebSocket.OPEN);
    s.ws.close();
  });
});

describe("Client handles TERMS_REQUIRED without signing out (source-level)", () => {
  test("HTTP 403 TERMS_REQUIRED → acceptance screen event, no toast", () => {
    const client = read("client/src/api/client.js");
    expect(client).toContain('export const TERMS_REQUIRED_EVENT = "linguachat:terms-required";');
    const i = client.indexOf('if (error.code === "TERMS_REQUIRED") {');
    expect(i).toBeGreaterThan(-1);
    expect(i).toBeLessThan(client.indexOf("window.__linguachat_toast(error.message"));
    expect(client.slice(i, i + 200)).toContain("window.dispatchEvent(new CustomEvent(TERMS_REQUIRED_EVENT));");
  });

  test("socket close 4005 → same event, no reconnect, tokens kept", () => {
    const socket = read("client/src/api/socket.js");
    const block = socket.slice(socket.indexOf("if (ev.code === 4005) {"), socket.indexOf("if (!this.intentionalClose && ev.code !== 4001)"));
    expect(block).toContain("this.intentionalClose = true;");
    expect(block).toContain("window.dispatchEvent(new CustomEvent(TERMS_REQUIRED_EVENT));");
    expect(block).not.toContain("clearTokens");
  });

  test("App turns the event into the acceptance screen", () => {
    const app = read("client/src/App.jsx");
    expect(app).toContain("window.addEventListener(TERMS_REQUIRED_EVENT, onTermsRequired);");
    expect(app).toContain("setUser({ termsRequired: true })");
  });

  test("error text exists in both languages", () => {
    expect(read("client/src/i18n/tr.js")).toContain('"errors.TERMS_REQUIRED":');
    expect(read("client/src/i18n/en.js")).toContain('"errors.TERMS_REQUIRED":');
  });
});
