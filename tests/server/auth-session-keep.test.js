const fs = require("fs");
const path = require("path");
const vm = require("vm");
const request = require("supertest");
const jwt = require("jsonwebtoken");
const { buildApp } = require("../helpers/buildApp");

/**
 * App start (authStore.initialize → GET /auth/me):
 *  - the server answers 401 when the session is really over (no / invalid /
 *    expired token, deleted account, revoked session via token_version)
 *  - only a 401 signs the user out; 429, 5xx and network errors keep the
 *    tokens and the request is tried again after a short wait
 */
const root = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const auth = (t) => ({ Authorization: `Bearer ${t}` });

// Run client/src/store/authStore.js (ESM) in a sandbox: a tiny zustand-like
// create(), a fake api whose answers the test scripts, and a setTimeout that
// records the wait and resolves at once.
function loadAuthStore(answers) {
  const tokens = { access: "tok" };
  const calls = [];
  const waits = [];
  const api = {
    get: async (endpoint) => {
      calls.push(endpoint);
      const next = answers.shift();
      if (next instanceof Error || (next && next.reject)) throw next.reject || next;
      return next;
    },
  };
  const create = (fn) => {
    let state;
    const set = (patch) => { state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }; };
    const get = () => state;
    state = fn(set, get);
    return { getState: () => state };
  };
  const src = read("client/src/store/authStore.js")
    .replace(/^import .*$/gm, "")
    .replace(/^export (const|function|let)/gm, "$1");
  const store = vm.runInNewContext(`${src}\n;useAuthStore`, {
    create, api, t: (k) => k,
    getAccessToken: () => tokens.access,
    setAccessToken: (v) => { tokens.access = v; },
    clearTokens: () => { tokens.access = null; },
    setTimeout: (fn, ms) => { waits.push(ms); fn(); },
    Promise,
  });
  return { store, tokens, calls, waits };
}

const ok = { data: { user: { id: "u1", displayName: "Elif" } } };
const fail = (status, code) => ({ reject: { status, code } });

describe("Server: which answers mean the session is over", () => {
  test("missing, invalid, expired token, revoked session and deleted account → 401", async () => {
    const { app, store } = buildApp();
    const config = require("../../server/config");
    const reg = await request(app).post("/api/auth/register")
      .send({ email: "keep1@t.io", password: "verysecure123", displayName: "Elif", kvkkAccepted: true, termsAccepted: true, ageConfirmed: true });
    expect(reg.status).toBe(201);
    const token = reg.body.data.accessToken;
    const id = reg.body.data.user.id;

    expect((await request(app).get("/api/auth/me").set(auth(token))).status).toBe(200);
    expect((await request(app).get("/api/auth/me")).status).toBe(401);
    expect((await request(app).get("/api/auth/me").set(auth("not-a-jwt"))).status).toBe(401);
    const expired = jwt.sign({ sub: id, role: "user", tv: 0 }, config.jwt.secret, { expiresIn: -10 });
    expect((await request(app).get("/api/auth/me").set(auth(expired))).status).toBe(401);

    // Password change elsewhere: token_version + 1 → the old token is revoked.
    store._raw.users.get(id).tokenVersion = 1;
    expect((await request(app).get("/api/auth/me").set(auth(token))).status).toBe(401);

    // Deleted (anonymized) account, with a token of the current version.
    const fresh = jwt.sign({ sub: id, role: "user", tv: 1 }, config.jwt.secret, { expiresIn: 60 });
    store._raw.users.get(id).deletedAt = new Date().toISOString();
    expect((await request(app).get("/api/auth/me").set(auth(fresh))).status).toBe(401);
  });

  test("a suspended or banned account is a 401 (session over), never a 403", async () => {
    const { app, store } = buildApp();
    const reg = await request(app).post("/api/auth/register")
      .send({ email: "keep2@t.io", password: "verysecure123", displayName: "Elif", kvkkAccepted: true, termsAccepted: true, ageConfirmed: true });
    const { accessToken: token, user: { id } } = reg.body.data;
    store._raw.users.get(id).suspendedAt = new Date().toISOString();
    const s = await request(app).get("/api/auth/me").set(auth(token));
    expect([s.status, s.body.code]).toEqual([401, "ACCOUNT_SUSPENDED"]);
    Object.assign(store._raw.users.get(id), { suspendedAt: null, bannedAt: new Date().toISOString() });
    const b = await request(app).get("/api/auth/me").set(auth(token));
    expect([b.status, b.body.code]).toEqual([401, "ACCOUNT_BANNED"]);

    // The check sits in authenticate and throws ApiError.unauthorized (utils/accountStatus.js).
    const authenticate = read("server/middleware/authenticate.js");
    const body = authenticate.slice(authenticate.indexOf("async function authenticate"), authenticate.indexOf("async function optionalAuth"));
    expect(body).toMatch(/assertAccountActive\(user\)/);
    expect(read("server/utils/accountStatus.js")).toMatch(/throw ApiError\.unauthorized\(BLOCK_MESSAGES\[code\]\)\.withCode\(code\)/);
    // The only non-401 answer is the Terms of Use gate (403 TERMS_REQUIRED, session kept).
    const forbidden = body.match(/ApiError\.forbidden\([^)]*\)(\.withCode\("[A-Z_]+"\))?/g) || [];
    expect(forbidden).toEqual(['ApiError.forbidden("Accept the current Terms of Use to continue").withCode("TERMS_REQUIRED")']);
    expect(body.match(/ApiError\.(\w+)/g).every((m) => m === "ApiError.unauthorized" || m === "ApiError.forbidden")).toBe(true);
  });
});

describe("authStore.initialize keeps the session on temporary errors", () => {
  test("401 → tokens removed, signed out", async () => {
    const s = loadAuthStore([fail(401)]);
    await s.store.getState().initialize();
    expect(s.tokens.access).toBeNull();
    expect(s.store.getState().user).toBeNull();
    expect(s.store.getState().isLoading).toBe(false);
    expect(s.calls).toHaveLength(1);
  });

  test.each([
    ["429 rate limited", fail(429, "RATE_LIMITED")],
    ["500 server error", fail(500)],
    ["503 while deploying", fail(503)],
    ["network error", { reject: { status: 0, code: "NETWORK_ERROR", isNetworkError: true } }],
  ])("%s → tokens kept, tried again after a short wait, then signed in", async (_name, error) => {
    const s = loadAuthStore([error, error, ok]);
    await s.store.getState().initialize();
    expect(s.tokens.access).toBe("tok");
    expect(s.store.getState().user).toEqual(ok.data.user);
    expect(s.store.getState().isLoading).toBe(false);
    expect(s.calls).toEqual(["/auth/me", "/auth/me", "/auth/me"]);
    expect(s.waits).toEqual([2000, 5000]);
  });

  test("waits grow and then stay at 15 s; a later 401 still signs out", async () => {
    const s = loadAuthStore([fail(429), fail(500), fail(502), fail(429), fail(429), fail(401)]);
    await s.store.getState().initialize();
    expect(s.waits).toEqual([2000, 5000, 10000, 15000, 15000]);
    expect(s.tokens.access).toBeNull();
    expect(s.store.getState().user).toBeNull();
  });

  test("the loading screen stays while retrying (no sign-in page in between)", async () => {
    const s = loadAuthStore([fail(429), ok]);
    let seenWhileWaiting = null;
    const origWaitsPush = s.waits.push.bind(s.waits);
    s.waits.push = (ms) => { seenWhileWaiting = { ...s.store.getState() }; return origWaitsPush(ms); };
    await s.store.getState().initialize();
    expect(seenWhileWaiting.isLoading).toBe(true);
    expect(seenWhileWaiting.user).toBeNull();
    expect(s.store.getState().user).toEqual(ok.data.user);
  });

  test("no token → signed out at once, no request", async () => {
    const s = loadAuthStore([]);
    s.tokens.access = null;
    await s.store.getState().initialize();
    expect(s.calls).toHaveLength(0);
    expect(s.store.getState().isLoading).toBe(false);
  });
});
