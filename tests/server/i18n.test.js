const fs = require("fs");
const path = require("path");
const vm = require("vm");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * Interface language groundwork (TR/EN).
 *  - client/src/i18n/tr.js and en.js have the same keys and placeholders
 *  - every t("…") key used in the client exists in both
 *  - every specific error code the HTTP server sends has an errors.<code> text
 *  - error responses carry a stable `code`; a library's own code never leaks
 *  - users.ui_lang: set / cleared from the profile, never shown to others
 */
const root = path.resolve(__dirname, "../..");

// The dictionaries are ESM ("export default { … }"); Jest does not transform the
// client, so read the object literal and evaluate it in a sandbox.
function loadDict(lang) {
  const src = fs.readFileSync(path.join(root, `client/src/i18n/${lang}.js`), "utf8");
  const body = src.slice(src.indexOf("export default") + "export default".length).trim().replace(/;\s*$/, "");
  return vm.runInNewContext(`(${body})`);
}

function walk(dir, exts, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, exts, out);
    else if (exts.test(f)) out.push(p);
  }
  return out;
}

const tr = loadDict("tr");
const en = loadDict("en");
const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("i18n dictionaries", () => {
  test("tr and en have exactly the same keys", () => {
    expect(Object.keys(tr).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(tr).length).toBeGreaterThan(30);
  });

  test("every text is a non-empty string with the same {placeholders} in both languages", () => {
    for (const key of Object.keys(tr)) {
      expect([key, typeof tr[key], typeof en[key]]).toEqual([key, "string", "string"]);
      expect(tr[key].trim()).not.toBe("");
      expect(en[key].trim()).not.toBe("");
      expect([key, placeholders(tr[key])]).toEqual([key, placeholders(en[key])]);
    }
  });

  test("every t(\"…\") key used in the client exists in both dictionaries", () => {
    const used = new Set();
    for (const f of walk(path.join(root, "client/src"), /\.(jsx?)$/)) {
      const src = fs.readFileSync(f, "utf8");
      for (const m of src.matchAll(/\bt\(\s*["']([A-Za-z0-9_.]+)["']/g)) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(20); // the login page and the profile setting use it
    const missing = [...used].filter((k) => !(k in tr) || !(k in en));
    expect(missing).toEqual([]);
  });

  test("the sign-in page has no hard-coded English left", () => {
    const src = fs.readFileSync(path.join(root, "client/src/pages/LoginPage.jsx"), "utf8");
    for (const s of ["Welcome Back", "Sign In", "Forgot password?", "Phone Number", "Resend code", "Create one"]) {
      expect(src).not.toContain(s);
    }
  });

  test("every specific error code sent over HTTP has an errors.<code> text", () => {
    const codes = new Set();
    for (const dir of ["server/modules", "server/middleware", "server/utils"]) {
      for (const f of walk(path.join(root, dir), /\.js$/)) {
        const src = fs.readFileSync(f, "utf8");
        for (const m of src.matchAll(/withCode\("([A-Z_]+)"\)/g)) codes.add(m[1]);
        for (const m of src.matchAll(/\bcode: "([A-Z_]+)"/g)) codes.add(m[1]);
      }
    }
    expect(codes.has("INVALID_CREDENTIALS")).toBe(true);
    const missing = [...codes].filter((c) => !(`errors.${c}` in tr) || !(`errors.${c}` in en));
    expect(missing).toEqual([]);
  });
});

describe("Error responses carry a stable code", () => {
  let app;
  beforeEach(() => { ({ app } = buildApp()); });

  async function register(email, phone) {
    const res = await request(app).post("/api/auth/register").send({
      kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email, phoneNumber: phone, password: "verysecure123", displayName: "Ece", primaryLang: "tr",
    });
    return res.body.data;
  }

  test("generic code from the status when none is set", async () => {
    const res = await request(app).get("/api/users/me/profile"); // no token
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("UNAUTHORIZED");
  });

  test("wrong password → 401 INVALID_CREDENTIALS (unknown account too)", async () => {
    await register("ece@t.io");
    const wrong = await request(app).post("/api/auth/login").send({ identifier: "ece@t.io", password: "wrongpass1" });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ code: "INVALID_CREDENTIALS", message: "Invalid credentials" });
    const unknown = await request(app).post("/api/auth/login").send({ identifier: "nobody@t.io", password: "wrongpass1" });
    expect(unknown.body.code).toBe("INVALID_CREDENTIALS");
  });

  test("schema validation → 400 VALIDATION_FAILED with details", async () => {
    const res = await request(app).post("/api/auth/register").send({ email: "x@t.io" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_FAILED");
    expect(Array.isArray(res.body.details)).toBe(true);
  });

  test("SMS sign-in for an unknown number → NO_ACCOUNT_FOR_PHONE; wrong code → OTP_WRONG_CODE", async () => {
    const none = await request(app).post("/api/auth/otp/request").send({ phone: "+90 555 777 0001", purpose: "login" });
    expect(none.status).toBe(404);
    expect(none.body.code).toBe("NO_ACCOUNT_FOR_PHONE");

    await register(undefined, "+90 555 777 0002");
    const sent = await request(app).post("/api/auth/otp/request").send({ phone: "+90 555 777 0002", purpose: "login" });
    expect(sent.status).toBe(200);
    const wrongCode = sent.body.data.dev.code === "000000" ? "111111" : "000000";
    const bad = await request(app).post("/api/auth/otp/verify").send({ phone: "+90 555 777 0002", code: wrongCode, purpose: "login" });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("OTP_WRONG_CODE");
  });

  test("a library error's own code never reaches the client", () => {
    const { errorHandler } = require("../../server/middleware/errorHandler");
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    jest.spyOn(console, "error").mockImplementation(() => {});
    const prismaLike = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    errorHandler(prismaLike, { originalUrl: "/x", method: "GET" }, res, () => {});
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json.mock.calls[0][0].code).toBe("INTERNAL");
    console.error.mockRestore();
  });
});

describe("Interface language (users.ui_lang)", () => {
  let app;
  beforeEach(() => { ({ app } = buildApp()); });

  async function signup(email, displayName) {
    const res = await request(app).post("/api/auth/register").send({
      kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email, password: "verysecure123", displayName, primaryLang: "tr",
    });
    return { token: res.body.data.accessToken, id: res.body.data.user.id };
  }

  test("set to en, then back to device language (null); kept apart from primaryLang", async () => {
    const a = await signup("ui1@t.io", "Ayşe");
    const set = await request(app).patch("/api/users/me/profile").set("Authorization", `Bearer ${a.token}`).send({ uiLang: "en" });
    expect(set.status).toBe(200);
    expect(set.body.data.user).toMatchObject({ uiLang: "en", primaryLang: "tr" });
    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${a.token}`);
    expect(me.body.data.user.uiLang).toBe("en");

    const clear = await request(app).patch("/api/users/me/profile").set("Authorization", `Bearer ${a.token}`).send({ uiLang: null });
    expect(clear.status).toBe(200);
    expect(clear.body.data.user.uiLang).toBeNull();
  });

  test("only tr / en are accepted", async () => {
    const a = await signup("ui2@t.io", "Ali");
    const res = await request(app).patch("/api/users/me/profile").set("Authorization", `Bearer ${a.token}`).send({ uiLang: "de" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_FAILED");
  });

  test("other users never see someone's interface language", async () => {
    const a = await signup("ui3@t.io", "Deniz");
    const b = await signup("ui4@t.io", "Ege");
    await request(app).patch("/api/users/me/profile").set("Authorization", `Bearer ${a.token}`).send({ uiLang: "en" });
    const seen = await request(app).get(`/api/users/${a.id}`).set("Authorization", `Bearer ${b.token}`);
    expect(seen.status).toBe(200);
    expect(seen.body.data.user).not.toHaveProperty("uiLang");
  });
});
