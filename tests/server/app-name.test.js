const fs = require("fs");
const path = require("path");

/**
 * The visible app name is "Interlisan" everywhere a user sees it: page title,
 * PWA manifest, logos, sign-up/sign-in screens, the KVKK page, notification
 * fallback title and e-mails. Internal identifiers (storage keys, cache name,
 * env defaults like the bucket) keep their old names, and the KVKK version is
 * unchanged — only the name changed, not the text.
 */
const ROOT = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("Visible app name: Interlisan", () => {
  test("page title, meta and PWA manifest", () => {
    const html = read("client/index.html");
    expect(html).toContain("<title>Interlisan</title>");
    expect(html).toContain('apple-mobile-web-app-title" content="Interlisan"');
    const manifest = JSON.parse(read("client/public/manifest.webmanifest"));
    expect(manifest.name).toBe("Interlisan");
    expect(manifest.short_name).toBe("Interlisan");
  });

  test("logos show I and screens show the new name", () => {
    expect(read("client/src/components/AppLayout.jsx")).toMatch(/sidebar-logo">I</);
    expect(read("client/src/components/AppLayout.jsx")).toContain('sidebar-brand-name">Interlisan<');
    expect(read("client/src/pages/LoginPage.jsx")).toMatch(/auth-logo">I</);
    expect(read("client/src/pages/RegisterPage.jsx")).toContain("Join Interlisan");
    expect(read("client/src/pages/KvkkPage.jsx")).toContain("Interlisan uygulaması kapsamında");
  });

  test("no user-facing LinguaChat text is left in client screens", () => {
    const dir = path.join(ROOT, "client/src");
    const files = [];
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p); else if (/\.(jsx?|tsx?)$/.test(e.name)) files.push(p);
      }
    })(dir);
    const offenders = [];
    for (const f of files) {
      fs.readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => {
        const t = line.trim();
        if (/^(\*|\/\/|\/\*)/.test(t)) return;            // comments
        if (/LinguaChat/.test(line)) offenders.push(`${path.relative(ROOT, f)}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  test("internal identifiers are unchanged", () => {
    expect(read("client/public/service-worker.js")).toContain('const CACHE_VERSION = "linguachat-v2"');
    expect(read("client/src/api/client.js")).toContain('"linguachat_access_token"');
    expect(read("client/capacitor.config.ts")).toContain('appId: "com.linguachat.app"');
    expect(read("server/config/index.js")).toContain('process.env.STORAGE_BUCKET || "linguachat"');
  });

  test("KVKK version is unchanged", () => {
    const { KVKK_VERSION } = require("../../server/utils/kvkk");
    expect(KVKK_VERSION).toBe("2026-12");
  });

  test("password reset e-mail: subject, text, html and default sender", async () => {
    jest.resetModules();
    const sent = [];
    jest.doMock("nodemailer", () => ({
      createTransport: () => ({ sendMail: async (m) => { sent.push(m); return { messageId: "m1" }; } }),
    }));
    const saved = { host: process.env.SMTP_HOST, from: process.env.SMTP_FROM };
    process.env.SMTP_HOST = "smtp.test";
    delete process.env.SMTP_FROM;
    try {
      const email = require("../../server/utils/email");
      await email.sendPasswordResetEmail({ to: "u@t.io", token: "tok", appUrl: "https://app.test" });
    } finally {
      if (saved.host === undefined) delete process.env.SMTP_HOST; else process.env.SMTP_HOST = saved.host;
      if (saved.from !== undefined) process.env.SMTP_FROM = saved.from;
    }
    const m = sent[0];
    expect(m.from).toBe("Interlisan <no-reply@linguachat.local>");
    expect(m.subject).toBe("Reset your Interlisan password");
    expect(m.text).toContain("your Interlisan account");
    expect(m.text).toContain("— Interlisan");
    expect(m.html).toContain("Reset your Interlisan password");
    expect(`${m.subject}${m.text}${m.html}`).not.toContain("LinguaChat");
  });
});
