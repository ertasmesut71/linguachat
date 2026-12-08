const fs = require("fs");
const path = require("path");
const vm = require("vm");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * Session checks (GET /auth/me on every app start, POST /auth/refresh) are not
 * sign-in attempts: they have their own wide limit and do not use up the
 * 10 / 15 min password limit. Password and SMS limits are unchanged.
 * The loading screen says so after 30 s of waiting and offers "Try again".
 */
const root = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const auth = (t) => ({ Authorization: `Bearer ${t}` });

function loadDict(lang) {
  const src = read(`client/src/i18n/${lang}.js`);
  const body = src.slice(src.indexOf("export default") + "export default".length).trim().replace(/;\s*$/, "");
  return vm.runInNewContext(`(${body})`);
}

async function register(app, email) {
  const res = await request(app).post("/api/auth/register")
    .send({ email, password: "verysecure123", displayName: "Elif", kvkkAccepted: true, termsAccepted: true, ageConfirmed: true });
  expect(res.status).toBe(201);
  return res;
}

describe("Server: session checks have their own limit", () => {
  test("many /auth/me and /auth/refresh calls do not use sign-in attempts; sign-in stays at 10 / 15 min", async () => {
    const { app } = buildApp();
    const reg = await register(app, "sess1@t.io");
    expect(reg.headers["ratelimit-remaining"]).toBe("9");
    const token = reg.body.data.accessToken;

    for (let i = 0; i < 40; i++) {
      const me = await request(app).get("/api/auth/me").set(auth(token));
      expect(me.status).toBe(200);
    }
    for (let i = 0; i < 5; i++) await request(app).post("/api/auth/refresh").send({});

    const statuses = [];
    for (let i = 0; i < 10; i++) {
      const r = await request(app).post("/api/auth/login").send({ identifier: "nobody@t.io", password: "wrong-password" });
      statuses.push(r.status);
      if (i === 0) expect(r.headers["ratelimit-remaining"]).toBe("8");
    }
    // register + 9 failed sign-ins = 10, the 11th sign-in request is blocked
    expect(statuses.slice(0, 9).every((s) => s === 401)).toBe(true);
    expect(statuses[9]).toBe(429);

    // The session check still works while sign-in is blocked.
    expect((await request(app).get("/api/auth/me").set(auth(token))).status).toBe(200);
  });

  test("session checks: 600 per 15 min per IP, then 429", async () => {
    const { app } = buildApp();
    const reg = await register(app, "sess2@t.io");
    const token = reg.body.data.accessToken;
    const first = await request(app).get("/api/auth/me").set(auth(token));
    expect(first.headers["ratelimit-limit"]).toBe("600");
    expect(first.headers["ratelimit-remaining"]).toBe("599");
    let last;
    for (let i = 0; i < 600; i++) last = await request(app).get("/api/auth/me").set(auth(token));
    expect(last.status).toBe(429);
    expect(last.body.code).toBe("RATE_LIMITED");
  }, 60000);

  test("other routes behind authLimiter still count (password change)", async () => {
    const { app } = buildApp();
    const reg = await register(app, "sess3@t.io");
    const r = await request(app).post("/api/users/me/password").set(auth(reg.body.data.accessToken))
      .send({ currentPassword: "wrong-password", newPassword: "anothersecure123" });
    expect(r.headers["ratelimit-remaining"]).toBe("8");
  });

  test("limit values: sign-in 10 / 15 min, SMS 5 / 10 min, session checks 600 / 15 min", () => {
    const src = read("server/middleware/rateLimit.js");
    const block = (name) => src.slice(src.indexOf(`const ${name} = createLimiter`)).split("});")[0];
    expect(block("authLimiter")).toMatch(/windowMs: 15 \* 60 \* 1000,\s*max: 10,/);
    expect(block("authLimiter")).toMatch(/skip: isSessionCheck,/);
    expect(block("otpLimiter")).toMatch(/windowMs: 10 \* 60 \* 1000,\s*max: 5,/);
    expect(block("sessionLimiter")).toMatch(/windowMs: 15 \* 60 \* 1000,\s*max: 600,/);
    expect(src).toMatch(/new Set\(\["\/api\/auth\/me", "\/api\/auth\/refresh"\]\)/);
    const routes = read("server/modules/auth/auth.routes.js");
    expect(routes).toMatch(/router\.get\("\/me", sessionLimiter, authenticate,/);
    expect(routes).toMatch(/router\.post\("\/refresh", sessionLimiter,/);
  });
});

describe("Server: rate limits see the real client IP (Cloudflare → Render)", () => {
  const { trustProxyHops } = require("../../server/utils/trustProxy");
  const RENDER = { RENDER: "true" };
  // As on Render: [what the client sent..., client IP (added by Cloudflare), Cloudflare edge IP (added by Render)].
  // The edge IP changes per request; the socket is Render's proxy.
  const xff = (client, i, spoof) => [spoof, client, `104.16.${i % 250}.${(i * 7) % 250}`].filter(Boolean).join(", ");
  const login = (app, header) => request(app).post("/api/auth/login").set("X-Forwarded-For", header)
    .send({ identifier: "nobody@t.io", password: "wrong-password" });

  test("2 hops on Render, 1 elsewhere (Docker Compose nginx)", () => {
    expect(trustProxyHops(RENDER)).toBe(2);
    expect(trustProxyHops({})).toBe(1);
    expect(trustProxyHops({ RENDER: "" })).toBe(1);
    const src = read("server/index.js");
    expect(src).toMatch(/app\.set\("trust proxy", require\("\.\/utils\/trustProxy"\)\.trustProxyHops\(\)\);/);
    expect(src).toMatch(/Cloudflare → Render → app/);
    expect(src).not.toMatch(/proxyCheck/);
    expect(fs.existsSync(path.join(root, "server/utils/proxyCheck.js"))).toBe(false);
  });

  test("one client is one counter, though the Cloudflare edge IP changes every request", async () => {
    const { app } = buildApp({ env: RENDER });
    const remaining = [];
    for (let i = 0; i < 10; i++) {
      const r = await login(app, xff("198.51.100.23", i));
      expect(r.status).toBe(401);
      remaining.push(r.headers["ratelimit-remaining"]);
    }
    expect(remaining).toEqual(["9", "8", "7", "6", "5", "4", "3", "2", "1", "0"]);
    expect((await login(app, xff("198.51.100.23", 99))).status).toBe(429);
  });

  test("a faked X-Forwarded-For does not get past the limit", async () => {
    const { app } = buildApp({ env: RENDER });
    const statuses = [];
    for (let i = 0; i < 12; i++) {
      // A new fake address (or several) on every request.
      const spoof = i % 2 ? `203.0.113.${i}` : `10.0.0.${i}, 192.0.2.${i}`;
      statuses.push((await login(app, xff("198.51.100.23", i, spoof))).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);

    // Faking the client's own address from another IP does not block that client either:
    // Cloudflare adds the sender's real IP after it.
    const other = await login(app, xff("198.51.100.99", 1, "198.51.100.23"));
    expect(other.status).toBe(401);
    expect(other.headers["ratelimit-remaining"]).toBe("9");
  });
});

// authStore.initialize with a fake clock: each wait moves the clock forward.
function loadAuthStore(answers) {
  const tokens = { access: "tok" };
  const waits = [];
  let clock = 1_000_000;
  const pending = [];
  const api = {
    get: async () => {
      const next = answers.shift();
      if (next && next.reject) throw next.reject;
      return next;
    },
  };
  const create = (fn) => {
    let state;
    const set = (patch) => { state = { ...state, ...patch }; };
    state = fn(set, () => state);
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
    // Manual timers: the test decides when a wait ends.
    setTimeout: (fn, ms) => { waits.push(ms); pending.push({ fn, ms }); },
    Date: { now: () => clock },
    Promise,
  });
  const flush = () => new Promise((r) => setImmediate(r));
  const elapse = async () => { const p = pending.shift(); clock += p.ms; p.fn(); await flush(); };
  return { store, tokens, waits, pending, elapse, flush, advanceClock: (ms) => { clock += ms; } };
}

const ok = { data: { user: { id: "u1" } } };
const busy = { reject: { status: 429 } };

describe("Loading screen after 30 s of waiting", () => {
  test("no note during the first 30 s; after that the note shows and stays until success", async () => {
    const s = loadAuthStore([busy, busy, busy, busy, busy, busy, ok]);
    const done = s.store.getState().initialize();
    await s.flush();
    // failures at 0, 2, 7, 17 s: still under 30 s
    for (let i = 0; i < 3; i++) {
      expect(s.store.getState().waitingForConnection).toBe(false);
      await s.elapse();
    }
    expect(s.store.getState().waitingForConnection).toBe(false);
    await s.elapse(); // 32 s: the 5th failure → note
    expect(s.store.getState().waitingForConnection).toBe(true);
    expect(s.store.getState().isLoading).toBe(true);
    await s.elapse(); // 47 s: 6th failure, note stays
    expect(s.store.getState().waitingForConnection).toBe(true);
    await s.elapse(); // success
    await done;
    expect(s.store.getState()).toMatchObject({ waitingForConnection: false, isLoading: false, user: ok.data.user });
    expect(s.tokens.access).toBe("tok");
  });

  test('"Try again" ends the wait at once and asks again', async () => {
    const s = loadAuthStore([busy, ok]);
    const done = s.store.getState().initialize();
    await s.flush();
    s.advanceClock(31000);
    expect(s.pending).toHaveLength(1); // waiting 2 s
    s.store.getState().retryNow();      // button
    await done;
    expect(s.store.getState().user).toEqual(ok.data.user);
  });

  test("a 401 while the note is shown still signs out and hides it", async () => {
    const s = loadAuthStore([busy, { reject: { status: 401 } }]);
    const done = s.store.getState().initialize();
    await s.flush();
    s.advanceClock(40000);
    await s.elapse();
    await done;
    expect(s.store.getState()).toMatchObject({ waitingForConnection: false, isLoading: false, user: null });
    expect(s.tokens.access).toBeNull();
  });

  test("App shows the note and the button on the loading screen; texts in TR and EN", () => {
    const appSrc = read("client/src/App.jsx");
    expect(appSrc).toMatch(/waitingForConnection && \(/);
    expect(appSrc).toMatch(/t\("app\.waitingForConnection"\)/);
    expect(appSrc).toMatch(/onClick=\{retryNow\}>\{t\("common\.tryAgain"\)\}/);
    expect(loadDict("tr")["app.waitingForConnection"]).toBe("Bağlantı bekleniyor, tekrar deneniyor…");
    expect(loadDict("en")["app.waitingForConnection"]).toBe("Waiting for connection, retrying…");
  });

  test("CLAUDE.md: a suspended account must answer 401", () => {
    expect(read("CLAUDE.md")).toMatch(/askıya alınan hesap server\/middleware\/authenticate\.js'te 401 dönmeli/);
  });
});
