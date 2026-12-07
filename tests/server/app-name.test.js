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

  test("brand logo images replace the letter logo; screens show the new name", () => {
    const layout = read("client/src/components/AppLayout.jsx");
    expect(layout).toContain('src="/icons/brand-mark-128.png"');
    expect(layout).not.toMatch(/sidebar-logo">I</);
    expect(layout).toContain('sidebar-brand-name">Interlisan<');
    for (const page of ["LoginPage", "RegisterPage"]) {
      const src = read(`client/src/pages/${page}.jsx`);
      expect(src).toContain('src="/icons/brand-logo-light.png"'); // dark UI → light logo
      expect(src).not.toMatch(/auth-logo">I</);
    }
    for (const f of ["brand-mark-128.png", "brand-logo-light.png", "favicon-32.png"]) {
      expect(fs.existsSync(path.join(ROOT, "client/public/icons", f))).toBe(true);
    }
    expect(read("client/index.html")).toContain('href="/icons/favicon-32.png"');
    // Sign-up title comes from the TR/EN dictionaries (i18n).
    expect(read("client/src/pages/RegisterPage.jsx")).toContain('t("register.title")');
    expect(read("client/src/i18n/en.js")).toContain('"register.title": "Join Interlisan"');
    expect(read("client/src/i18n/tr.js")).toContain(`"register.title": "Interlisan'a katılın"`);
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
    expect(m.html).toContain('<img src="https://app.test/icons/icon-192.png"');
    expect(`${m.subject}${m.text}${m.html}`).not.toContain("LinguaChat");
  });
});

describe("Interlisan app icons", () => {
  const sharp = require("sharp");
  const icon = (f) => path.join(ROOT, "client/public/icons", f);

  test("manifest icons exist with the declared sizes", async () => {
    const manifest = JSON.parse(read("client/public/manifest.webmanifest"));
    for (const i of manifest.icons) {
      const m = await sharp(path.join(ROOT, "client/public", i.src)).metadata();
      expect(`${m.width}x${m.height}`).toBe(i.sizes);
    }
    for (const [f, s] of [["icon-1024.png", 1024], ["favicon-32.png", 32]]) {
      const m = await sharp(icon(f)).metadata();
      expect([m.width, m.height]).toEqual([s, s]);
    }
  });

  // Farthest non-background pixel from the centre, as a fraction of the canvas.
  async function reach(file, isBackground) {
    const { data, info } = await sharp(icon(file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const W = info.width, c = W / 2;
    let max = 0;
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (!isBackground(data[i], data[i + 1], data[i + 2], data[i + 3])) max = Math.max(max, Math.hypot(x + 0.5 - c, y + 0.5 - c));
    }
    return max / W;
  }

  test("maskable icon: dark background, whole symbol inside the 80% safe circle", async () => {
    const near = (a, b) => Math.abs(a - b) < 6;
    const r = await reach("icon-maskable-512.png", (R, G, B) => near(R, 10) && near(G, 10) && near(B, 15));
    expect(r).toBeGreaterThan(0.3);            // the symbol is there and not tiny
    expect(r).toBeLessThanOrEqual(0.40);       // radius of the 80% safe zone
    const { data } = await sharp(icon("icon-maskable-512.png")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([data[0], data[1], data[2], data[3]]).toEqual([10, 10, 15, 255]);   // opaque dark corner
  });

  test("Android adaptive foreground fits the 66/108 safe circle", async () => {
    const r = await reach("icon-foreground.png", (R, G, B, A) => A <= 8);
    expect(r).toBeLessThanOrEqual(33 / 108);
  });
});
