const fs = require("fs");
const path = require("path");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * Platform admin panel (/admin, API /api/admin/*, users.role = "admin").
 * - Only admins; everyone else 403 (no token 401).
 * - User list: name, signup, last seen, plan, today's / this month's usage, status;
 *   search; phone and e-mail masked (last 4). Never message content.
 * - Suspend (1 day / 7 days / indefinite, with a reason), unsuspend, permanent ban,
 *   manual plan (free / active). Suspended or banned → 401 everywhere, sessions end
 *   (token_version + 1). An admin cannot act on their own account.
 * - Every action is written to admin_actions (who, what, whom, when, why).
 * - Spend: today's API spend, budget / hard-limit state, last 7 days.
 */

const ROOT = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const ALL = { kvkkAccepted: true, termsAccepted: true, ageConfirmed: true };
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

let app, store;
async function signUp(email, extra = {}) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/register").send({ email, password: "verysecure123", displayName: email.split("@")[0], ...ALL, ...extra });
  expect(res.status).toBe(201);
  return { agent, id: res.body.data.user.id, token: res.body.data.accessToken, auth: bearer(res.body.data.accessToken) };
}
async function setup() {
  ({ app, store } = buildApp());
  const admin = await signUp("boss@t.io");
  store._raw.users.get(admin.id).role = "admin";
  const user = await signUp("ahmet.yilmaz71@gmail.com", { phoneNumber: "+905551234567", displayName: "Ahmet Y" });
  return { admin, user };
}
const login = (identifier, password = "verysecure123") => request(app).post("/api/auth/login").send({ identifier, password });

describe("Access: admins only", () => {
  test("a normal user gets 403 on every admin endpoint; no token 401", async () => {
    const { user } = await setup();
    const uid = "00000000-0000-0000-0000-000000000001";
    for (const [method, url, body] of [
      ["get", "/api/admin/users"],
      ["get", "/api/admin/spend"],
      ["get", "/api/admin/actions"],
      ["post", `/api/admin/users/${uid}/suspend`, { reason: "spam spam", duration: "1d" }],
      ["post", `/api/admin/users/${uid}/unsuspend`, {}],
      ["post", `/api/admin/users/${uid}/ban`, { reason: "spam spam" }],
      ["post", `/api/admin/users/${uid}/plan`, { plan: "active" }],
    ]) {
      const res = await request(app)[method](url).set(user.auth).send(body);
      expect([url, res.status]).toEqual([url, 403]);
      expect((await request(app)[method](url).send(body)).status).toBe(401);
    }
    expect(store._raw.adminActions).toHaveLength(0);
  });

  test("moderator role is not admin", async () => {
    const { user } = await setup();
    store._raw.users.get(user.id).role = "moderator";
    expect((await request(app).get("/api/admin/users").set(user.auth)).status).toBe(403);
  });

  test("group-admin routes under /api/admin/:chatId still reach the group handler", async () => {
    const { user } = await setup();
    const res = await request(app).post("/api/admin/00000000-0000-0000-0000-0000000000aa/promote")
      .set(user.auth).send({ userId: "00000000-0000-0000-0000-0000000000bb" });
    expect(res.status).toBe(403);
    expect(res.body.message || "").toMatch(/Not a member/);
  });
});

describe("User list", () => {
  test("columns, masked phone / e-mail, usage today and this month, status; no private fields", async () => {
    const { admin, user } = await setup();
    const { turkeyDay } = require("../../server/modules/usage/usage.service");
    const today = turkeyDay();
    await store.addUsage(user.id, today, "translation", 7);
    await store.addUsage(user.id, today, "ai", 2);
    if (today.slice(8) !== "01") await store.addUsage(user.id, `${today.slice(0, 8)}01`, "translation", 5);
    await store.updateUser(user.id, { bio: "secret bio", subscriptionStatus: "active" });

    const res = await request(app).get("/api/admin/users").set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(2);
    const row = res.body.data.users.find((u) => u.id === user.id);
    expect(Object.keys(row).sort()).toEqual(["createdAt", "displayName", "email", "id", "lastSeenAt", "phone", "plan", "role", "status", "usage"].sort());
    expect(row.email).toBe("•••az71@•••");
    expect(row.phone).toBe("•••4567");
    expect(row.plan).toBe("plus");
    expect(row.status).toEqual({ state: "active" });
    expect(row.usage.day).toEqual({ translation: 7, ai: 2 });
    expect(row.usage.month.translation).toBe(today.slice(8) !== "01" ? 12 : 7);
    const raw = JSON.stringify(res.body);
    for (const leak of ["ahmet.yilmaz71", "5551234567", "secret bio", "passwordHash", "tokenVersion"]) expect(raw).not.toContain(leak);
  });

  test("search by name, e-mail or phone; pages", async () => {
    const { admin } = await setup();
    const q = async (s) => (await request(app).get(`/api/admin/users?q=${encodeURIComponent(s)}`).set(admin.auth)).body.data;
    expect((await q("ahmet")).users.map((u) => u.displayName)).toEqual(["Ahmet Y"]);
    expect((await q("gmail.com")).total).toBe(1);
    expect((await q("555 123")).total).toBe(1);
    expect((await q("nobody-here")).total).toBe(0);
    const page2 = await request(app).get("/api/admin/users?page=2").set(admin.auth);
    expect(page2.body.data).toMatchObject({ page: 2, users: [] });
    expect((await request(app).get("/api/admin/users?page=0").set(admin.auth)).status).toBe(400);
  });
});

describe("Suspend, ban, unsuspend", () => {
  test("suspend 1 day: 401 ACCOUNT_SUSPENDED, sessions end, login refused, audit row written", async () => {
    const { admin, user } = await setup();
    const before = Date.now();
    const res = await request(app).post(`/api/admin/users/${user.id}/suspend`).set(admin.auth).send({ reason: "Spam reports", duration: "1d" });
    expect(res.status).toBe(200);
    expect(res.body.data.user.status.state).toBe("suspended");
    const raw = store._raw.users.get(user.id);
    expect(new Date(raw.suspendedUntil).getTime() - before).toBeGreaterThanOrEqual(24 * 3600e3 - 5000);
    expect(new Date(raw.suspendedUntil).getTime() - before).toBeLessThanOrEqual(24 * 3600e3 + 5000);
    expect(raw.tokenVersion).toBe(1);

    const me = await request(app).get("/api/auth/me").set(user.auth);
    expect([me.status, me.body.code]).toEqual([401, "ACCOUNT_SUSPENDED"]);
    expect((await user.agent.post("/api/auth/refresh")).status).toBe(401);
    const l = await login("ahmet.yilmaz71@gmail.com");
    expect([l.status, l.body.code]).toEqual([401, "ACCOUNT_SUSPENDED"]);
    // A wrong password never reveals the account state.
    const wrong = await login("ahmet.yilmaz71@gmail.com", "wrong-password");
    expect(wrong.body.code).toBe("INVALID_CREDENTIALS");

    expect(store._raw.adminActions).toHaveLength(1);
    expect(store._raw.adminActions[0]).toMatchObject({
      adminId: admin.id, action: "suspend", targetUserId: user.id, reason: "Spam reports",
      details: { duration: "1d" },
    });
    expect(store._raw.adminActions[0].createdAt).toBeTruthy();
  });

  test("7 days and indefinite; an expired suspension counts as lifted", async () => {
    const { admin, user } = await setup();
    await request(app).post(`/api/admin/users/${user.id}/suspend`).set(admin.auth).send({ reason: "Abuse x", duration: "7d" });
    const raw = store._raw.users.get(user.id);
    expect(Math.round((new Date(raw.suspendedUntil) - Date.now()) / 86400e3)).toBe(7);
    await request(app).post(`/api/admin/users/${user.id}/suspend`).set(admin.auth).send({ reason: "Abuse y", duration: "indefinite" });
    expect(raw.suspendedUntil).toBeNull();
    expect((await login("ahmet.yilmaz71@gmail.com")).status).toBe(401);

    raw.suspendedUntil = new Date(Date.now() - 1000);
    expect((await login("ahmet.yilmaz71@gmail.com")).status).toBe(200);
  });

  test("ban: 401 ACCOUNT_BANNED; unsuspend lifts it and login works again", async () => {
    const { admin, user } = await setup();
    const b = await request(app).post(`/api/admin/users/${user.id}/ban`).set(admin.auth).send({ reason: "Fraud attempt" });
    expect(b.body.data.user.status.state).toBe("banned");
    const l = await login("ahmet.yilmaz71@gmail.com");
    expect([l.status, l.body.code]).toEqual([401, "ACCOUNT_BANNED"]);
    expect((await request(app).get("/api/chats").set(user.auth)).status).toBe(401);

    const u = await request(app).post(`/api/admin/users/${user.id}/unsuspend`).set(admin.auth).send({ reason: "Appeal accepted" });
    expect(u.body.data.user.status).toEqual({ state: "active" });
    expect((await login("ahmet.yilmaz71@gmail.com")).status).toBe(200);
    expect(store._raw.adminActions.map((a) => a.action)).toEqual(["ban", "unsuspend"]);
    expect(store._raw.adminActions[1]).toMatchObject({ reason: "Appeal accepted", details: { was: "banned" } });
  });

  test("an admin cannot suspend, ban or re-plan their own account", async () => {
    const { admin } = await setup();
    for (const [action, body] of [["suspend", { reason: "self test", duration: "1d" }], ["ban", { reason: "self test" }], ["plan", { plan: "active" }], ["unsuspend", {}]]) {
      const res = await request(app).post(`/api/admin/users/${admin.id}/${action}`).set(admin.auth).send(body);
      expect([action, res.status, res.body.code]).toEqual([action, 400, "ADMIN_SELF_ACTION"]);
    }
    expect(store._raw.users.get(admin.id)).toMatchObject({ suspendedAt: null, bannedAt: null, tokenVersion: 0 });
    expect(store._raw.adminActions).toHaveLength(0);
  });

  test("a reason (3+ chars) and a known duration are required; unknown user 404", async () => {
    const { admin, user } = await setup();
    for (const body of [{ duration: "1d" }, { reason: "ab", duration: "1d" }, { reason: "valid reason", duration: "30d" }]) {
      expect((await request(app).post(`/api/admin/users/${user.id}/suspend`).set(admin.auth).send(body)).status).toBe(400);
    }
    expect((await request(app).post(`/api/admin/users/${user.id}/ban`).set(admin.auth).send({})).status).toBe(400);
    expect((await request(app).post("/api/admin/users/not-a-uuid/ban").set(admin.auth).send({ reason: "valid reason" })).status).toBe(400);
    expect((await request(app).post("/api/admin/users/00000000-0000-0000-0000-000000000009/ban").set(admin.auth).send({ reason: "valid reason" })).status).toBe(404);
    expect(store._raw.adminActions).toHaveLength(0);
  });
});

describe("Plan", () => {
  test("manual plan change free ↔ active, audited with from / to", async () => {
    const { admin, user } = await setup();
    const up = await request(app).post(`/api/admin/users/${user.id}/plan`).set(admin.auth).send({ plan: "active", reason: "Beta tester" });
    expect(up.body.data.user.plan).toBe("plus");
    expect(store._raw.users.get(user.id).subscriptionStatus).toBe("active");
    await request(app).post(`/api/admin/users/${user.id}/plan`).set(admin.auth).send({ plan: "free" });
    expect(store._raw.users.get(user.id).subscriptionStatus).toBe("free");
    expect((await request(app).post(`/api/admin/users/${user.id}/plan`).set(admin.auth).send({ plan: "family" })).status).toBe(400);
    expect(store._raw.adminActions.map((a) => [a.action, a.details])).toEqual([
      ["set_plan", { from: "free", to: "active" }],
      ["set_plan", { from: "active", to: "free" }],
    ]);
    // A plan change does not end the user's sessions.
    expect((await request(app).get("/api/auth/me").set(user.auth)).status).toBe(200);
  });

  test("audit log endpoint lists the actions newest first", async () => {
    const { admin, user } = await setup();
    await request(app).post(`/api/admin/users/${user.id}/plan`).set(admin.auth).send({ plan: "active" });
    await request(app).post(`/api/admin/users/${user.id}/suspend`).set(admin.auth).send({ reason: "Spam reports", duration: "1d" });
    const res = await request(app).get("/api/admin/actions").set(admin.auth);
    expect(res.body.data.actions.map((a) => a.action)).toEqual(["suspend", "set_plan"]);
  });
});

describe("Spend panel", () => {
  test("today's total, budget / hard-limit state, last 7 days", async () => {
    const { admin } = await setup();
    const { turkeyDay } = require("../../server/modules/usage/usage.service");
    const Q = require("../../server/config/quotas");
    const today = turkeyDay();
    const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 3);
    const threeAgo = d.toISOString().slice(0, 10);
    d.setUTCDate(d.getUTCDate() - 10);
    await store.addApiSpend(today, "anthropic", (Q.brake.dailyBudgetUsd + 0.5) * 1e6);
    await store.addApiSpend(today, "openai", 0.25e6);
    await store.addApiSpend(threeAgo, "anthropic", 1.5e6);
    await store.addApiSpend(d.toISOString().slice(0, 10), "anthropic", 99e6); // older than 7 days

    const res = await request(app).get("/api/admin/spend").set(admin.auth);
    expect(res.status).toBe(200);
    const s = res.body.data;
    expect(s.day).toBe(today);
    expect(s.today.usd).toBeCloseTo(Q.brake.dailyBudgetUsd + 0.75, 6);
    expect(s.today.calls).toBe(2);
    expect(s.today.byProvider.map((p) => p.provider).sort()).toEqual(["anthropic", "openai"]);
    expect(s.budget).toEqual({
      dailyBudgetUsd: Q.brake.dailyBudgetUsd, hardLimitUsd: Q.brake.hardLimitUsd,
      freeStopped: true, allStopped: Q.brake.dailyBudgetUsd + 0.75 >= Q.brake.hardLimitUsd,
    });
    expect(s.last7).toHaveLength(7);
    expect(s.last7[6].day).toBe(today);
    expect(s.last7.find((x) => x.day === threeAgo).usd).toBeCloseTo(1.5, 6);
    expect(s.last7.reduce((a, x) => a + x.usd, 0)).toBeLessThan(99);
  });
});

describe("Every sign-in path refuses a blocked account (source-level)", () => {
  test("login, refresh, SMS login and desktop pairing call assertAccountActive", () => {
    const service = read("server/modules/auth/auth.service.js");
    expect(service.match(/assertAccountActive\(user\)/g)).toHaveLength(2); // login + refresh
    expect(read("server/modules/auth/auth.controller.js")).toMatch(/NO_ACCOUNT_FOR_PHONE[\s\S]{0,200}assertAccountActive\(user\);\s*const accessToken/);
    expect(read("server/modules/auth/pairing.service.js")).toMatch(/assertAccountActive\(user\);\s*\n\s*\n?\s*\/\/ Mint/);
    // Every place that signs an access token is one of those four.
    const signers = ["server/modules/auth/auth.service.js", "server/modules/auth/auth.controller.js", "server/modules/auth/pairing.service.js"]
      .map((f) => (read(f).match(/signAccessToken\(/g) || []).length);
    expect(signers).toEqual([4, 1, 1]); // auth.service: register, login, refresh, issueSession (after a password change, user already signed in)
  });

  test("suspending ends open sockets; the socket refuses a blocked account with 4003", () => {
    expect(read("server/modules/admin/platform.service.js")).toMatch(/if \(revokeSessions\) closeUserSockets\(userId\)/);
    const ws = read("server/ws/socketServer.js");
    expect(ws).toMatch(/const blocked = accountBlockCode\(user\);\s*if \(blocked\) \{ ws\.close\(WS_CLOSE_ACCOUNT_BLOCKED, blocked\); return; \}/);
    expect(require("../../server/utils/accountStatus").WS_CLOSE_ACCOUNT_BLOCKED).toBe(4003);
  });
});

describe("WebSocket", () => {
  const http = require("http");
  const WebSocket = require("ws");
  const { createMemoryStore } = require("../helpers/buildApp");
  let httpServer, wsAddress, wsStore, signAccessToken;

  beforeEach(async () => {
    jest.resetModules();
    wsStore = createMemoryStore();
    jest.doMock(path.resolve(__dirname, "../../server/db/store.js"), () => wsStore, { virtual: false });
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

  test.each([["suspended", { suspendedAt: new Date().toISOString() }], ["banned", { bannedAt: new Date().toISOString() }]])("%s → closed with 4003", async (_l, fields) => {
    const u = await wsStore.createUser({ email: "w@ws.io", passwordHash: "x", displayName: "W" });
    Object.assign(wsStore._raw.users.get(u.id), fields);
    const ws = new WebSocket(`${wsAddress}?token=${encodeURIComponent(signAccessToken({ id: u.id, role: "user" }))}`);
    const code = await new Promise((resolve) => ws.on("close", (c) => resolve(c)));
    expect(code).toBe(4003);
  });
});

describe("Data, privacy and scripts", () => {
  test("migration only adds nullable columns and a new table (no DROP, no data change)", () => {
    const sql = read("server/db/prisma/migrations/20261211000000_add_admin_panel/migration.sql");
    const statements = sql.split("\n").filter((l) => l.trim() && !l.trim().startsWith("--")).join("\n");
    expect(statements).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|ALTER COLUMN|RENAME)\b/i);
    expect(statements.match(/ALTER TABLE "users" ADD COLUMN IF NOT EXISTS/g)).toHaveLength(4);
    expect(statements).not.toMatch(/ADD COLUMN[^;]*(NOT NULL|DEFAULT)/);
    expect(statements).toMatch(/CREATE TABLE IF NOT EXISTS "admin_actions"/);
    expect(statements).not.toMatch(/"role"/);
  });

  test("other users never see suspension fields", () => {
    const { publicUser } = require("../../server/utils/publicUser");
    const pub = publicUser({ id: "x", displayName: "A", suspendedAt: "t", suspendedUntil: "t", suspensionReason: "r", bannedAt: "t" });
    expect(pub).toEqual({ id: "x", displayName: "A" });
  });

  test("the admin service reads no message, chat or media data", () => {
    const src = read("server/modules/admin/platform.service.js");
    expect(src).not.toMatch(/store\.(\w*(Message|Chat|Media|Translation|Call)\w*)/);
    expect([...src.matchAll(/store\.(\w+)/g)].map((m) => m[1]).sort())
      .toEqual(["adminListUsage", "adminListUsers", "adminUpdateAccount", "findUserById", "listAdminActions", "listApiSpend"]);
  });

  test("set-admin.js shows the current role first and changes only that user's role", () => {
    const src = read("server/scripts/set-admin.js");
    expect(src.indexOf("Current role")).toBeGreaterThan(0);
    expect(src.indexOf("Current role")).toBeLessThan(src.indexOf("prisma.user.update"));
    expect(src.match(/prisma\.\w+\.(update|updateMany|create|delete|deleteMany|upsert|\$executeRaw\w*)\(/g)).toEqual(["prisma.user.update("]);
    expect(src).toMatch(/prisma\.user\.update\(\{ where: \{ id: user\.id \}, data: \{ role: "admin" \}/);
  });
});

describe("Client (source-level)", () => {
  test("/admin opens only for role admin; the profile links to it only for admins", () => {
    const app = read("client/src/App.jsx");
    expect(app).toContain('<Route path="/admin" element={needsTerms ? <TermsGate /> : <ProtectedRoute>{user?.role === "admin" ? <AdminPage /> : <Navigate to="/" replace />}</ProtectedRoute>} />');
    expect(read("client/src/pages/ProfilePage.jsx")).toMatch(/user\?\.role === "admin" && \([\s\S]{0,200}navigate\("\/admin"\)/);
  });

  test("the panel calls only /admin endpoints and shows no message data", () => {
    const page = read("client/src/pages/AdminPage.jsx");
    const calls = [...page.matchAll(/api\.(get|post)\(`?"?([^`"?$]+)/g)].map((m) => m[2]);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.startsWith("/admin/")).toBe(true);
    expect(page).not.toMatch(/\/chats|\/messages/);
  });

  test("every admin text key and the new error codes exist in TR and EN", () => {
    const page = read("client/src/pages/AdminPage.jsx") + read("client/src/pages/ProfilePage.jsx");
    const dict = (f) => read(f);
    const tr = dict("client/src/i18n/tr.js"), en = dict("client/src/i18n/en.js");
    const keys = new Set([...page.matchAll(/t\("(admin\.[\w.]+)"/g)].map((m) => m[1]));
    for (const dyn of ["state.active", "state.suspended", "state.banned", "state.deleted", "planName.free", "planName.plus",
      "role.admin", "role.moderator", "duration.1d", "duration.7d", "duration.indefinite",
      "spend.state.ok", "spend.state.freeStopped", "spend.state.allStopped",
      "log.type.suspend", "log.type.unsuspend", "log.type.ban", "log.type.set_plan"]) keys.add(`admin.${dyn}`);
    for (const code of ["ACCOUNT_SUSPENDED", "ACCOUNT_BANNED", "ADMIN_SELF_ACTION", "ADMIN_USER_DELETED"]) keys.add(`errors.${code}`);
    for (const k of keys) {
      expect([k, tr.includes(`"${k}":`), en.includes(`"${k}":`)]).toEqual([k, true, true]);
    }
    expect(tr).toContain('"errors.ACCOUNT_SUSPENDED": "Hesabınız askıya alındı."');
    expect(tr).toContain('"errors.ACCOUNT_BANNED": "Hesabınız engellendi."');
  });
});
