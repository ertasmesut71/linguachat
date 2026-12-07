const fs = require("fs");
const path = require("path");
const vm = require("vm");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * TR | EN switch on the signed-out pages.
 *  - the choice works without signing in (kept on this device)
 *  - after sign-in / sign-up it is saved to users.ui_lang
 *  - a language already saved in the profile wins
 */
const root = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

function loadDict(lang) {
  const src = read(`client/src/i18n/${lang}.js`);
  const body = src.slice(src.indexOf("export default") + "export default".length).trim().replace(/;\s*$/, "");
  return vm.runInNewContext(`(${body})`);
}

// Run client/src/i18n/index.js (ESM, imports React) in a sandbox with a fake
// browser: localStorage, navigator.languages and document.
function loadI18n({ navLang = "tr-TR", storage = {} } = {}) {
  const store = new Map(Object.entries(storage));
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const document = { documentElement: { lang: "" } };
  const src = read("client/src/i18n/index.js")
    .replace(/^import .*$/gm, "")
    .replace(/^export (function|const|let)/gm, "$1");
  const api = vm.runInNewContext(
    `${src}\n;({ chooseUiLangSignedOut, applyUserUiLang, getUiLang, setUiLang, splitSlot, t })`,
    {
      tr: loadDict("tr"), en: loadDict("en"),
      useMemo: () => {}, useSyncExternalStore: () => {},
      localStorage, document, navigator: { languages: [navLang], language: navLang },
    },
  );
  return { ...api, store, document };
}

describe("Language switch before sign-in (client logic)", () => {
  test("TR | EN applies at once and is kept on the device", () => {
    const i = loadI18n({ navLang: "tr-TR" });
    expect(i.getUiLang()).toBe("tr");
    i.chooseUiLangSignedOut("en");
    expect(i.getUiLang()).toBe("en");
    expect(i.document.documentElement.lang).toBe("en");
    expect(i.t("login.title")).toBe("Welcome Back");
    expect(i.store.get("linguachat_ui_lang")).toBe("en");

    // A reload of the sign-in page starts in the chosen language.
    const again = loadI18n({ navLang: "tr-TR", storage: Object.fromEntries(i.store) });
    expect(again.getUiLang()).toBe("en");
  });

  test("after sign-in with no saved language the choice is returned to be saved", () => {
    const i = loadI18n({ navLang: "tr-TR" });
    i.chooseUiLangSignedOut("en");
    expect(i.applyUserUiLang(null)).toBe("en");
    expect(i.getUiLang()).toBe("en");
    expect(i.store.has("linguachat_ui_lang_pending")).toBe(false);
  });

  test("a language saved in the profile wins over the sign-in page choice", () => {
    const i = loadI18n({ navLang: "en-US" });
    i.chooseUiLangSignedOut("en");
    expect(i.applyUserUiLang("tr")).toBeNull();
    expect(i.getUiLang()).toBe("tr");
    expect(i.store.has("linguachat_ui_lang_pending")).toBe(false);
  });

  test("no choice and nothing saved → device language, nothing to save", () => {
    const i = loadI18n({ navLang: "de-DE", storage: { linguachat_ui_lang: "tr" } });
    expect(i.applyUserUiLang(null)).toBeNull();
    expect(i.getUiLang()).toBe("en");
  });

  test("an old server that does not send uiLang changes nothing", () => {
    const i = loadI18n({ navLang: "tr-TR" });
    i.chooseUiLangSignedOut("en");
    expect(i.applyUserUiLang(undefined)).toBeNull();
    expect(i.getUiLang()).toBe("en");
    expect(i.store.get("linguachat_ui_lang_pending")).toBe("en"); // kept for later
  });

  test("splitSlot puts an element where {name} is", () => {
    const i = loadI18n();
    expect(i.splitSlot("{link}'ni okudum", "link")).toEqual(["", "'ni okudum"]);
    expect(i.splitSlot("I accept the {link}.", "link")).toEqual(["I accept the ", "."]);
    expect(i.splitSlot("no slot", "link")).toEqual(["no slot", ""]);
  });
});

describe("Language switch on the signed-out pages (source)", () => {
  const pages = ["LoginPage", "RegisterPage", "ForgotPasswordPage", "ResetPasswordPage", "QRLoginPage"];

  test.each(pages)("%s shows the TR | EN switch and uses t()", (name) => {
    const src = read(`client/src/pages/${name}.jsx`);
    expect(src).toContain("<AuthLangSwitch />");
    expect(src).toMatch(/const t = useT\(\);/);
  });

  test("the switch offers exactly TR and EN and calls chooseUiLangSignedOut", () => {
    const src = read("client/src/components/ui/AuthLangSwitch.jsx");
    expect(src).toContain('btn("tr", "TR")');
    expect(src).toContain('btn("en", "EN")');
    expect(src).toContain("chooseUiLangSignedOut(lang)");
  });

  test("after sign-in the App saves a pending choice to the profile", () => {
    const src = read("client/src/App.jsx");
    expect(src).toMatch(/const toSave = applyUserUiLang\(user\.uiLang\)/);
    expect(src).toMatch(/api\.patch\("\/users\/me\/profile", \{ uiLang: toSave \}\)/);
  });

  test("no hard-coded English left on the sign-up, password and QR pages", () => {
    const samples = {
      RegisterPage: ["Join Interlisan", "Display Name", "Create Account", "Already have an account?", "Primary Language"],
      ForgotPasswordPage: ["Reset your password", "Send Reset Link", "Back to login", "Set New Password", "Tekrar gönder ("],
      ResetPasswordPage: ["Choose a new password", "Reset Password", "Go to Login"],
      QRLoginPage: ["Sign in with QR code", "Generating secure QR code", "Try again", "Back to login"],
    };
    for (const [name, list] of Object.entries(samples)) {
      const src = read(`client/src/pages/${name}.jsx`);
      for (const s of list) expect([name, src.includes(s)]).toEqual([name, false]);
    }
  });
});

describe("Sign-in responses carry the saved interface language", () => {
  let app;
  beforeEach(() => { ({ app } = buildApp()); });

  test("sign-up returns uiLang null; after saving, sign-in returns it", async () => {
    const reg = await request(app).post("/api/auth/register").send({
      kvkkAccepted: true, email: "sw1@t.io", password: "verysecure123", displayName: "Su", primaryLang: "tr",
    });
    expect(reg.status).toBe(201);
    expect(reg.body.data.user.uiLang).toBeNull();

    const token = reg.body.data.accessToken;
    const saved = await request(app).patch("/api/users/me/profile").set("Authorization", `Bearer ${token}`).send({ uiLang: "en" });
    expect(saved.status).toBe(200);

    const login = await request(app).post("/api/auth/login").send({ identifier: "sw1@t.io", password: "verysecure123" });
    expect(login.status).toBe(200);
    expect(login.body.data.user.uiLang).toBe("en");
  });
});
