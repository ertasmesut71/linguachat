const fs = require("fs");
const path = require("path");
const vm = require("vm");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * QR login (/qr-login, /scan) and rate limits.
 *
 * Before: /api/auth/pairing/* ran through authLimiter (10 / 15 min) twice — once
 * via the /api/auth mount and once via its own mount — so the page's status checks
 * every 2 s hit 429 after about 5 checks. Now the QR routes have their own limits
 * and the sign-in limits stay as strict as before.
 */
const root = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

function loadDict(lang) {
  const src = read(`client/src/i18n/${lang}.js`);
  const body = src.slice(src.indexOf("export default") + "export default".length).trim().replace(/;\s*$/, "");
  return vm.runInNewContext(`(${body})`);
}

async function startPairing(app) {
  const res = await request(app).post("/api/auth/pairing/create").send({ deviceLabel: "Desktop" });
  expect(res.status).toBe(200);
  return res.body.data;
}

describe("Server: QR status checks have their own limit", () => {
  test("many status checks do not touch the sign-in limit; sign-in stays at 10 / 15 min", async () => {
    const { app } = buildApp();
    const { code, nonce } = await startPairing(app);

    // 50 checks = 2.5 minutes of waiting at one every 3 s: all still "pending".
    for (let i = 0; i < 50; i++) {
      const r = await request(app).post("/api/auth/pairing/poll").send({ code, nonce });
      expect(r.status).toBe(200);
      expect(r.body.data.status).toBe("pending");
    }

    // The sign-in limit is untouched by those checks: 10 attempts, then 429.
    const statuses = [];
    for (let i = 0; i < 11; i++) {
      const r = await request(app).post("/api/auth/login").send({ identifier: "nobody@t.io", password: "wrong-password" });
      statuses.push(r.status);
      if (i === 0) expect(r.headers["ratelimit-remaining"]).toBe("9");
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  test("status checks: 60 per minute per IP, then 429 (stops runaway clients)", async () => {
    const { app } = buildApp();
    const { code, nonce } = await startPairing(app);
    let last;
    for (let i = 0; i < 61; i++) last = await request(app).post("/api/auth/pairing/poll").send({ code, nonce });
    expect(last.status).toBe(429);
    expect(last.body.code).toBe("RATE_LIMITED");
  });

  test("creating QR codes: 30 per 15 min per IP, then 429; it does not use sign-in attempts", async () => {
    const { app } = buildApp();
    let last;
    for (let i = 0; i < 31; i++) last = await request(app).post("/api/auth/pairing/create").send({});
    expect(last.status).toBe(429);
    const login = await request(app).post("/api/auth/login").send({ identifier: "nobody@t.io", password: "wrong-password" });
    expect(login.status).toBe(401);
    expect(login.headers["ratelimit-remaining"]).toBe("9");
  });

  test("approving (signed-in phone) still goes through the sign-in limiter, once per request", async () => {
    const { app } = buildApp();
    const reg = await request(app).post("/api/auth/register")
      .send({ email: "qr1@t.io", password: "verysecure123", displayName: "Elif", kvkkAccepted: true, termsAccepted: true, ageConfirmed: true });
    expect(reg.headers["ratelimit-remaining"]).toBe("9");
    const { code, nonce } = await startPairing(app);
    const ok = await request(app).post("/api/auth/pairing/approve")
      .set("Authorization", `Bearer ${reg.body.data.accessToken}`).send({ code });
    expect(ok.status).toBe(200);
    expect(ok.headers["ratelimit-remaining"]).toBe("8");
    const done = await request(app).post("/api/auth/pairing/poll").send({ code, nonce });
    expect(done.body.data.status).toBe("approved");
  });

  test("server/index.js mounts the QR routes before /api/auth and without authLimiter (buildApp mirrors it)", () => {
    for (const file of ["server/index.js", "tests/helpers/buildApp.js"]) {
      const src = read(file);
      const pairing = src.indexOf('app.use("/api/auth/pairing", pairingRoutes)');
      const authMount = src.indexOf('app.use("/api/auth", authLimiter, authRoutes)');
      expect(pairing).toBeGreaterThan(-1);
      expect(authMount).toBeGreaterThan(pairing);
      expect(src).not.toMatch(/\/api\/auth\/pairing", authLimiter/);
    }
    const routes = read("server/modules/auth/pairing.routes.js");
    expect(routes).toMatch(/"\/create",\s*pairingCreateLimiter,/);
    expect(routes).toMatch(/"\/approve",\s*authLimiter,/);
    expect(routes).toMatch(/"\/poll",\s*pairingPollLimiter,/);
  });

  test("password and SMS limits are unchanged", () => {
    const src = read("server/middleware/rateLimit.js");
    const block = (name) => src.slice(src.indexOf(`const ${name} = createLimiter`)).split("});")[0];
    expect(block("authLimiter")).toMatch(/windowMs: 15 \* 60 \* 1000,\s*max: 10,/);
    expect(block("otpLimiter")).toMatch(/windowMs: 10 \* 60 \* 1000,\s*max: 5,/);
    expect(read("server/index.js")).toMatch(/app\.use\("\/api\/auth\/otp", otpLimiter\)/);
    expect(read("server/modules/auth/auth.routes.js")).toMatch(/"\/password-reset\/sms\/request", otpLimiter/);
  });
});

describe("QR page: calm status checks", () => {
  const page = read("client/src/pages/QRLoginPage.jsx");

  test("checks every 3 s, one at a time (next one after the answer), no setInterval", () => {
    expect(page).toMatch(/const POLL_INTERVAL_MS = 3000;/);
    expect(page).not.toMatch(/setInterval\(/);
    expect(page).toMatch(/schedule\(POLL_INTERVAL_MS\)/);
  });

  test("on 429 / 5xx / network error it waits 10, 20, then 30 s and shows a short note", () => {
    expect(page).toMatch(/const BACKOFF_MS = \[10000, 20000, 30000\];/);
    expect(page).toMatch(/err\?\.status === 429 \|\| err\?\.status === 0 \|\| err\?\.status >= 500/);
    expect(page).toMatch(/schedule\(BACKOFF_MS\[Math\.min\(failures\+\+, BACKOFF_MS\.length - 1\)\]\)/);
    expect(page).toMatch(/t\("qr\.slowDown"\)/);
    // No toast for each status check; the page shows its own note.
    expect(page).toMatch(/\{ silent: true \}/);
    expect(read("client/src/api/client.js")).toMatch(/!options\.silent && window\.__linguachat_toast/);
  });

  test("stops by itself once the code is past its expiry", () => {
    expect(page).toMatch(/Date\.now\(\) >= new Date\(pairing\.expiresAt\)\.getTime\(\)/);
  });
});

describe("QR link opened while signed out", () => {
  test("/scan is not a silent redirect: the page explains and offers sign-in", () => {
    const app = read("client/src/App.jsx");
    // Signed-in users who still have to accept the terms see the acceptance screen first.
    expect(app).toContain('<Route path="/scan" element={needsTerms ? <TermsGate /> : <ScanQRPage />} />');
    const scan = read("client/src/pages/ScanQRPage.jsx");
    expect(scan).not.toMatch(/navigate\("\/login"/);
    expect(scan).toMatch(/if \(!user\) \{/);
    expect(scan).toMatch(/t\("scan\.signedOut"\)/);
    expect(scan).toMatch(/<Link to="\/login" state=\{\{ from: location \}\}/);
    expect(scan).toMatch(/<AuthLangSwitch \/>/);
  });

  test("after sign-in the user comes back to the approval screen with the code", () => {
    const login = read("client/src/pages/LoginPage.jsx");
    expect(login).toMatch(/location\.state\.from\.pathname \+ \(location\.state\.from\.search \|\| ""\)/);
  });

  test("texts in Turkish and English", () => {
    const tr = loadDict("tr");
    const en = loadDict("en");
    expect(tr["scan.signedOut"]).toBe("Bu kodu Interlisan'a giriş yapmış bir cihazla onaylamalısınız. Hesabınız varsa giriş yapın, sonra onay ekranına dönersiniz.");
    expect(en["scan.signedOut"]).toMatch(/^You need to approve this code with a device that is signed in to Interlisan\./);
    expect(tr["qr.slowDown"]).toBeTruthy();
    expect(en["qr.slowDown"]).toBeTruthy();
  });
});
