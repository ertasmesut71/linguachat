const fs = require("fs");
const path = require("path");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * Daily and monthly usage quotas (server/config/quotas.js) and the emergency brake.
 * Unit: each started 500 characters = 1 translation. Cache hits are not counted. The
 * sender pays; a recipient's own translation is paid by the recipient. Days start at
 * 00:00 Turkey time. In a group, quota left > 0 → every language is translated.
 */

const ROOT = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const Q = require("../../server/config/quotas");

describe("Quota units, days and output limits", () => {
  const usage = require("../../server/modules/usage/usage.service");
  const { outputBudget, estimateTokens } = require("../../server/utils/claude");

  test("Turkey day: 21:30 UTC is already the next day in Turkey", () => {
    expect(usage.turkeyDay(new Date("2026-12-08T21:30:00Z"))).toBe("2026-12-09");
    expect(usage.turkeyDay(new Date("2026-12-08T20:59:00Z"))).toBe("2026-12-08");
  });

  test("each started 500 characters = 1 translation", () => {
    expect(usage.translationUnits("a")).toBe(1);
    expect(usage.translationUnits("a".repeat(500))).toBe(1);
    expect(usage.translationUnits("a".repeat(501))).toBe(2);
    expect(usage.translationUnits("a".repeat(10_000))).toBe(20);
  });

  test("max_tokens follows the input: estimated tokens × 3 + 100, capped", () => {
    expect(estimateTokens("Hello")).toBe(3);
    expect(estimateTokens("こんにちは")).toBe(5);
    expect(outputBudget("Hello", { cap: 8192 })).toBe(109);
    expect(outputBudget("a".repeat(10_000), { cap: 8192 })).toBe(8192);
    expect(outputBudget("a".repeat(5000))).toBe(4096);
  });

  test("smaller fixed limits for the other AI calls", () => {
    const ai = read("server/modules/ai/ai.service.js");
    const docs = read("server/modules/ai/documents.service.js");
    expect(ai).toMatch(/_callClaude\(prompt, 300, \{ effort: "low", label: "smart-replies" \}\)/);
    expect(ai).toMatch(/_callClaude\(prompt, 800, \{ label: "chat-summary" \}\)/);
    expect(ai).toMatch(/_callClaude\(prompt, outputBudget\(text\), \{ label: "rewrite" \}\)/);
    expect(ai).toMatch(/_callClaude\(prompt, outputBudget\(text\), \{ effort: "low", label: "grammar" \}\)/);
    expect(docs).toMatch(/callClaudeText\(prompt, 1500, "doc-summary"\)/);
    expect(docs).toMatch(/callClaudeText\(prompt, 1000, "doc-ask"\)/);
    expect(docs).toMatch(/callClaudeVision\(prompt, base64, mediaType, 4000, "doc-ocr"\)/);
    expect(docs).toMatch(/callClaudeText\(prompt, 1500, "tasks"\)/);
  });

  test("summary and tasks read the newest messages up to 30,000 characters", () => {
    const { newestLines } = require("../../server/modules/ai/ai.service");
    const lines = Array.from({ length: 50 }, (_, i) => `${String(i).padStart(2, "0")}:${"x".repeat(9_000)}`);
    const kept = newestLines(lines);
    expect(kept.join("\n").length).toBeLessThanOrEqual(30_000);
    expect(kept.map((l) => l.slice(0, 2))).toEqual(["47", "48", "49"]); // newest, oldest first
    expect(newestLines(["a", "b"])).toEqual(["a", "b"]);
  });

  test("smart replies read each message up to 500 characters", () => {
    expect(read("server/modules/ai/ai.service.js")).toMatch(/String\(msg\.content \|\| ""\)\.slice\(0, SMART_REPLY_MSG_CHARS\)/);
    expect(read("server/modules/ai/ai.service.js")).toMatch(/const SMART_REPLY_MSG_CHARS = 500;/);
  });

  test("the numbers live in one config file", () => {
    expect(Q.plans.free.translation).toEqual({ day: 50, month: 800 });
    expect(Q.plans.plus.translation).toEqual({ day: 300, month: 3000 });
    expect(Q.plans.free.voiceSeconds.month).toBe(600);
    expect(Q.plans.plus.voiceSeconds.month).toBe(2400);
    expect(Q.plans.free.voiceMaxSecondsPerMessage).toBe(60);
    expect(Q.plans.plus.voiceMaxSecondsPerMessage).toBe(120);
    expect(Q.plans.free.ai.month).toBe(0);
    expect(Q.plans.free.grammar.month).toBe(30);
    expect(Q.plans.plus.ai.month).toBe(100);
    expect(Q.plans.plus.aiDoc.month).toBe(10);
    expect(Q.translationUnitChars).toBe(500);
    expect(Q.timeZone).toBe("Europe/Istanbul");
    expect(read("server/utils/voiceLimits.js")).toMatch(/plans\.free\.voiceMaxSecondsPerMessage/);
    expect(read("client/src/components/chat/VoiceRecorder.jsx")).toMatch(/useIsPlus\(\) \? 120 : 60/);
  });

  test("migration only adds two tables", () => {
    const sql = read("server/db/prisma/migrations/20261209000000_add_usage_quotas/migration.sql");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "usage_daily"/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "api_spend_daily"/);
    expect(sql).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE|TRUNCATE)\b/i);
  });
});

describe("Translation quotas", () => {
  let app, store, usage, translation, today;
  const auth = (u) => ({ Authorization: `Bearer ${u.token}` });

  async function register(name, lang) {
    const r = await request(app).post("/api/auth/register")
      .send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: `${name}@q.io`, password: "Pass1234!", displayName: name, primaryLang: lang });
    if (r.status !== 201) throw new Error(`register ${name}: ${r.status}`);
    const user = { token: r.body.data.accessToken, id: r.body.data.user.id };
    await store.updateUser(user.id, { primaryLang: lang });
    return user;
  }
  async function chatOf(creator, ...members) {
    const chat = await store.createChat({ type: members.length > 1 ? "group" : "direct", createdBy: creator.id, name: "Q" });
    for (const u of [creator, ...members]) await store.addChatMember({ chatId: chat.id, userId: u.id });
    return chat;
  }
  async function send(sender, chat, content, lang = "tr") {
    const msg = await store.createMessage({ chatId: chat.id, senderId: sender.id, type: "text", content });
    const quota = { skipped: [] };
    const results = await translation.translateForRecipients(msg.id, content, lang, chat.id, sender.id, { quota });
    return { msg, results, quota };
  }
  const used = async (u, metric) => (await usage.statusFor(u.id)).metrics[metric];

  let alice, bob, kenji;
  beforeEach(async () => {
    ({ app, store } = buildApp());
    usage = require("../../server/modules/usage/usage.service");
    translation = require("../../server/modules/translation/translation.service");
    usage._resetBrakeCache();
    today = usage.turkeyDay();
    alice = await register("alice", "tr");
    bob = await register("bob", "en");
    kenji = await register("kenji", "ja");
  });

  test("the sender pays: 1 unit per started 500 characters; cache hits are free", async () => {
    const chat = await chatOf(alice, bob);
    const first = await send(alice, chat, "Merhaba dünya");
    expect(first.results[bob.id].translatedText).toBe("[EN] Merhaba dünya");
    expect((await used(alice, "translation")).day.used).toBe(1);
    expect((await used(bob, "translation")).day.used).toBe(0);

    await send(alice, chat, "Merhaba dünya"); // same text again: cache, not counted
    expect((await used(alice, "translation")).day.used).toBe(1);

    await send(alice, chat, "ş".repeat(1001)); // 3 units
    expect((await used(alice, "translation")).day.used).toBe(4);
  });

  test("group: each target language counts; quota left > 0 → every language is translated", async () => {
    const chat = await chatOf(alice, bob, kenji);
    await store.addUsage(alice.id, today, "translation", 49); // 1 left
    const { results, quota } = await send(alice, chat, "Toplantı yarın");
    expect(results[bob.id].translatedText).toBe("[EN] Toplantı yarın");
    expect(results[kenji.id].translatedText).toBe("[JA] Toplantı yarın");
    expect(quota.skipped).toEqual([]);
    expect((await used(alice, "translation")).day.used).toBe(51);
  });

  test("used up: sent untranslated, recipients get a neutral marker, sender a notice", async () => {
    const chat = await chatOf(alice, bob, kenji);
    await store.addUsage(alice.id, today, "translation", 50);
    const { results, quota } = await send(alice, chat, "Bugün gelemiyorum");
    expect(results).toEqual({});
    expect(quota.skipped.sort()).toEqual(["en", "ja"]);
    expect(quota.code).toBe("QUOTA_EXCEEDED");
    expect(usage.untranslatedMeta(quota)).toEqual({ untranslated: true, untranslatedLangs: expect.arrayContaining(["en", "ja"]) });
    expect(usage.quotaNotice(quota)).toEqual({ code: "QUOTA_EXCEEDED", metric: "translation", warning: null });
    expect((await used(alice, "translation")).day.used).toBe(50);
  });

  test("used up, but a cached translation is still delivered (cache is free)", async () => {
    const chat = await chatOf(alice, bob);
    await send(alice, chat, "Günaydın");
    await store.addUsage(alice.id, today, "translation", 60);
    const { results, quota } = await send(alice, chat, "Günaydın");
    expect(results[bob.id].translatedText).toBe("[EN] Günaydın");
    expect(quota.skipped).toEqual([]);
  });

  test("monthly limit: free 800 a month", async () => {
    const chat = await chatOf(alice, bob);
    await store.addUsage(alice.id, `${today.slice(0, 8)}01`, "translation", 800);
    const { quota } = await send(alice, chat, "Ay sonu");
    expect(quota.code).toBe("QUOTA_EXCEEDED");
    expect((await used(alice, "translation")).month).toEqual({ used: 800, limit: 800 });
  });

  test("Plus: 300 a day", async () => {
    await store.updateUser(alice.id, { subscriptionStatus: "active" });
    const chat = await chatOf(alice, bob);
    await store.addUsage(alice.id, today, "translation", 299);
    expect((await send(alice, chat, "Plus bir")).quota.skipped).toEqual([]);
    expect((await send(alice, chat, "Plus iki")).quota.skipped).toEqual(["en"]);
  });

  test("crossing 80% gives a warning (40 of 50 today)", async () => {
    const chat = await chatOf(alice, bob);
    await store.addUsage(alice.id, today, "translation", 39);
    const { quota } = await send(alice, chat, "Uyarı");
    expect(quota.warning).toEqual({ metric: "translation", period: "day", used: 40, limit: 50 });
    expect(usage.quotaNotice(quota)).toEqual({ code: null, metric: "translation", warning: quota.warning });
  });

  test("a recipient translating on demand pays for it, and gets 429 when used up", async () => {
    const chat = await chatOf(alice, bob);
    const msg = await store.createMessage({ chatId: chat.id, senderId: alice.id, type: "text", content: "Elle çevir" });
    const r = await request(app).post(`/api/translate/message/${msg.id}`).set(auth(bob)).send({ targetLang: "fr" });
    expect(r.status).toBe(200);
    expect((await used(bob, "translation")).day.used).toBe(1);
    expect((await used(alice, "translation")).day.used).toBe(0);

    await store.addUsage(bob.id, today, "translation", 50);
    const r2 = await request(app).post(`/api/translate/message/${msg.id}`).set(auth(bob)).send({ targetLang: "de" });
    expect(r2.status).toBe(429);
    expect(r2.body.code).toBe("QUOTA_EXCEEDED");
  });

  test("socket path: live captions translate only final parts, paid by the speaker", () => {
    const src = read("server/ws/socketServer.js");
    expect(src).toMatch(/if \(!membership\?\.autoTranslate \|\| !isFinal\)/);
    expect(src).toMatch(/translateLiveChunk\(cleanTranscript, senderLang, chatId, m\.userId, userId\)/);
    expect(src).toMatch(/translateForRecipients\(\s*message\.id, message\.content, senderLang, chatId, userId, \{ quota \}/);
    expect(src).toMatch(/quota: quotaNotice\(quota\)/);
  });

  test("GET /api/usage/me: plan, today and this month", async () => {
    await store.addUsage(alice.id, today, "translation", 7);
    const free = await request(app).get("/api/usage/me").set(auth(alice));
    expect(free.status).toBe(200);
    expect(free.body.data.plan).toBe("free");
    expect(free.body.data.metrics.translation).toEqual({ day: { used: 7, limit: 50 }, month: { used: 7, limit: 800 } });
    expect(free.body.data.metrics.grammar.month.limit).toBe(30);

    await store.updateUser(bob.id, { subscriptionStatus: "active" });
    const plus = await request(app).get("/api/usage/me").set(auth(bob));
    expect(plus.body.data.plan).toBe("plus");
    expect(plus.body.data.metrics.ai.month.limit).toBe(100);
    expect(plus.body.data.metrics.aiDoc.month.limit).toBe(10);
    expect(plus.body.data.metrics.grammar).toBeUndefined(); // counted as ai on Plus
    expect(plus.body.data.voiceMaxSecondsPerMessage).toBe(120);
  });

  describe("emergency brake", () => {
    test("over API_DAILY_BUDGET_USD: free stops, Plus continues; over the hard limit: everyone stops", async () => {
      await store.updateUser(bob.id, { subscriptionStatus: "active" });
      await store.addApiSpend(today, "anthropic", 3.2 * 1e6);
      usage._resetBrakeCache();
      expect(await usage.check(alice.id, "translation")).toMatchObject({ ok: false, code: "DAILY_BUDGET_REACHED" });
      expect(await usage.check(bob.id, "translation")).toEqual({ ok: true });

      await store.addApiSpend(today, "openai", 7 * 1e6);
      usage._resetBrakeCache();
      expect(await usage.check(bob.id, "translation")).toMatchObject({ ok: false, code: "DAILY_BUDGET_REACHED" });
    });

    test("translations stop for free senders with the neutral marker", async () => {
      const chat = await chatOf(alice, bob);
      await store.addApiSpend(today, "anthropic", 3.5 * 1e6);
      usage._resetBrakeCache();
      const { quota } = await send(alice, chat, "Fren");
      expect(quota.code).toBe("DAILY_BUDGET_REACHED");
      expect(usage.quotaNotice(quota).code).toBe("DAILY_BUDGET_REACHED");
    });

    test("80% of the budget and of the hard limit are logged once", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      await usage.recordSpend("anthropic", 2.5);
      await usage.recordSpend("anthropic", 0.01);
      const lines = warn.mock.calls.map((c) => c.join(" ")).filter((l) => l.startsWith("[budget]"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/API_DAILY_BUDGET_USD/);
      await usage.recordSpend("anthropic", 6);
      expect(warn.mock.calls.map((c) => c.join(" ")).filter((l) => /API_DAILY_HARD_LIMIT_USD/.test(l))).toHaveLength(1);
      warn.mockRestore();
    });

    test("defaults $3 / $10, read from the environment", () => {
      expect(Q.brake.dailyBudgetUsd).toBe(Number(process.env.API_DAILY_BUDGET_USD) || 3);
      expect(Q.brake.hardLimitUsd).toBe(Number(process.env.API_DAILY_HARD_LIMIT_USD) || 10);
      expect(read("server/config/quotas.js")).toMatch(/num\(process\.env\.API_DAILY_BUDGET_USD, 3\)/);
      expect(read("server/config/quotas.js")).toMatch(/num\(process\.env\.API_DAILY_HARD_LIMIT_USD, 10\)/);
    });

    test("every answered Claude call adds its cost to today's spend", async () => {
      const config = require("../../server/config");
      const { callClaude } = require("../../server/utils/claude");
      const saved = { fetch: global.fetch, model: config.anthropic.model };
      config.anthropic.model = "claude-haiku-5-5";
      global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 10000, output_tokens: 2000 } }) }));
      const log = jest.spyOn(console, "log").mockImplementation(() => {});
      try {
        await callClaude({ content: "x", maxTokens: 100, label: "translate" });
        await new Promise((r) => setImmediate(r));
        expect(await store.getApiSpendMicroUsd(today)).toBe(2000); // $0.001 + $0.001
      } finally {
        global.fetch = saved.fetch;
        config.anthropic.model = saved.model;
        log.mockRestore();
      }
    });
  });
});

describe("AI and grammar quotas (HTTP)", () => {
  let app, store, usage, today;
  const auth = (u) => ({ Authorization: `Bearer ${u.token}` });
  async function register(name) {
    const r = await request(app).post("/api/auth/register")
      .send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: `${name}@ai.io`, password: "Pass1234!", displayName: name });
    return { token: r.body.data.accessToken, id: r.body.data.user.id };
  }
  const grammar = (u) => request(app).post("/api/ai/grammar").set(auth(u)).send({ text: "merhaba dunya", lang: "tr" });

  beforeEach(async () => {
    ({ app, store } = buildApp());
    usage = require("../../server/modules/usage/usage.service");
    usage._resetBrakeCache();
    today = usage.turkeyDay();
  });

  test("free: grammar 30 a month, counted only when it succeeds", async () => {
    const u = await register("freegram");
    await store.addUsage(u.id, today, "grammar", 29);
    expect((await grammar(u)).status).toBe(200);
    await new Promise((r) => setImmediate(r));
    expect((await usage.statusFor(u.id)).metrics.grammar.month.used).toBe(30);
    const r = await grammar(u);
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("QUOTA_EXCEEDED");
  });

  test("Plus: grammar counts as AI; 100 AI actions a month", async () => {
    const u = await register("plusgram");
    await store.updateUser(u.id, { subscriptionStatus: "active" });
    expect((await grammar(u)).status).toBe(200);
    await new Promise((r) => setImmediate(r));
    const s = (await usage.statusFor(u.id)).metrics;
    expect(s.ai.month.used).toBe(1);
    await store.addUsage(u.id, today, "ai", 99);
    expect((await grammar(u)).status).toBe(429);
  });

  test("Plus: document summary/question at most 10 a month (also counted as AI)", async () => {
    const u = await register("plusdoc");
    await store.updateUser(u.id, { subscriptionStatus: "active" });
    await store.addUsage(u.id, today, "aiDoc", 10);
    const r = await request(app).post("/api/ai/files/some-file/summarize").set(auth(u)).send({});
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("QUOTA_EXCEEDED");
    // OCR is not a document summary/question: only the AI total applies
    const ocr = await request(app).post("/api/ai/files/some-file/ocr").set(auth(u)).send({});
    expect(ocr.status).not.toBe(429);
  });

  test("a failed AI action is not counted", async () => {
    const u = await register("plusfail");
    await store.updateUser(u.id, { subscriptionStatus: "active" });
    const r = await request(app).post("/api/ai/files/no-such-file/summarize").set(auth(u)).send({});
    expect(r.status).toBeGreaterThanOrEqual(400);
    await new Promise((r2) => setImmediate(r2));
    const s = (await usage.statusFor(u.id)).metrics;
    expect(s.ai.month.used).toBe(0);
    expect(s.aiDoc.month.used).toBe(0);
  });

  test("every paid AI route has a quota gate", () => {
    const routes = read("server/modules/ai/ai.routes.js");
    for (const [route, feature] of [["smart-replies", "ai"], ["/chats/:chatId/summary", "ai"], ["/rewrite", "ai"], ["/grammar", "grammar"], ["/files/:fileId/summarize", "aiDoc"], ["/files/:fileId/ask", "aiDoc"], ["/files/:fileId/ocr", "ai"], ["/chats/:chatId/tasks", "ai"]]) {
      const line = routes.split("\n").find((l) => l.includes(route) && /router\.(get|post)/.test(l));
      expect(line).toContain(`quotaGate("${feature}")`);
    }
  });
});

describe("Voice quota and speech-to-text", () => {
  let app, store, usage, voice, today;
  async function register(name, lang) {
    const r = await request(app).post("/api/auth/register")
      .send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: `${name}@v.io`, password: "Pass1234!", displayName: name });
    const id = r.body.data.user.id;
    await store.updateUser(id, { primaryLang: lang });
    return { token: r.body.data.accessToken, id };
  }

  beforeEach(async () => {
    ({ app, store } = buildApp());
    usage = require("../../server/modules/usage/usage.service");
    voice = require("../../server/modules/voice/voice.service");
    usage._resetBrakeCache();
    today = usage.turkeyDay();
  });

  test("voice seconds are counted for the sender; used up → audio delivered without transcript", async () => {
    const a = await register("va", "tr");
    const b = await register("vb", "en");
    const chat = await store.createChat({ type: "direct", createdBy: a.id });
    for (const u of [a, b]) await store.addChatMember({ chatId: chat.id, userId: u.id });

    const ok = await voice.processVoiceMessage(Buffer.from("fake-audio"), "audio/webm", 12, a.id, chat.id);
    expect(ok.message.metadata.sttStatus).toBe("ok");
    expect((await usage.statusFor(a.id)).metrics.voiceSeconds.month.used).toBe(12);

    await store.addUsage(a.id, today, "voiceSeconds", 600);
    const skipped = await voice.processVoiceMessage(Buffer.from("fake-audio"), "audio/webm", 12, a.id, chat.id);
    expect(skipped.message.metadata).toMatchObject({ sttStatus: "quota", translationStatus: "skipped", untranslated: true, audioUrl: expect.any(String) });
    expect(skipped.recipientTranslations).toEqual({});
    expect(skipped.quota).toEqual({ code: "QUOTA_EXCEEDED", metric: "voiceSeconds", warning: null });
  });

  test("gpt-transcribe by default with a `languages` hint; whisper-1 keeps `language`; cost recorded", async () => {
    const saved = { fetch: global.fetch, model: process.env.OPENAI_STT_MODEL };
    const forms = [];
    global.fetch = jest.fn(async (url, opts) => {
      forms.push(opts.body);
      return { ok: true, status: 200, json: async () => ({ text: "Merhaba", usage: { type: "duration", seconds: 40 } }) };
    });
    try {
      delete process.env.OPENAI_STT_MODEL;
      const r = await voice._transcribeWithWhisper({ buffer: Buffer.from("x"), mimeType: "audio/webm", duration: 30 }, "tr");
      expect(r).toMatchObject({ transcript: "Merhaba", seconds: 40 });
      expect(forms[0].get("model")).toBe("gpt-transcribe");
      expect(forms[0].get("languages[]")).toBe("tr");
      expect(forms[0].has("language")).toBe(false);
      await new Promise((res) => setImmediate(res));
      expect(await store.getApiSpendMicroUsd(today)).toBe(3000); // 40 s × $0.0045/min

      process.env.OPENAI_STT_MODEL = "whisper-1";
      await voice._transcribeWithWhisper({ buffer: Buffer.from("x"), mimeType: "audio/webm" }, "tr");
      expect(forms[1].get("language")).toBe("tr");
      expect(forms[1].has("languages[]")).toBe(false);
    } finally {
      global.fetch = saved.fetch;
      if (saved.model === undefined) delete process.env.OPENAI_STT_MODEL; else process.env.OPENAI_STT_MODEL = saved.model;
    }
  });

  test("a rejected language hint (400) is retried once without it", async () => {
    const saved = global.fetch;
    const forms = [];
    global.fetch = jest.fn(async (url, opts) => {
      forms.push(opts.body);
      return forms.length === 1
        ? { ok: false, status: 400, text: async () => "bad param" }
        : { ok: true, status: 200, json: async () => ({ text: "Merhaba" }) };
    });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const r = await voice._transcribeWithWhisper({ buffer: Buffer.from("x"), mimeType: "audio/webm" }, "tr");
      expect(r.transcript).toBe("Merhaba");
      expect(forms[1].has("languages[]")).toBe(false);
    } finally {
      global.fetch = saved;
      warn.mockRestore();
    }
  });
});

describe("Client: quota texts and displays", () => {
  test("neutral 'Çevrilmedi' label, sender notices and the profile meter", () => {
    const tr = read("client/src/i18n/tr.js");
    const en = read("client/src/i18n/en.js");
    expect(tr).toMatch(/"bubble.notTranslated": "Çevrilmedi"/);
    expect(en).toMatch(/"bubble.notTranslated": "Not translated"/);
    for (const key of ["errors.QUOTA_EXCEEDED", "errors.DAILY_BUDGET_REACHED", "quota.translationUsedUp", "quota.voiceUsedUp", "quota.warning", "usage.title"]) {
      expect(tr).toContain(`"${key}"`);
      expect(en).toContain(`"${key}"`);
    }
    const bubble = read("client/src/components/chat/MessageBubble.jsx");
    expect(bubble).toMatch(/notTranslated && <span className="bubble-not-translated"/);
    expect(read("client/src/store/chatStore.js")).toMatch(/if \(quota\) notifyQuota\(quota\)/);
    expect(read("client/src/pages/ProfilePage.jsx")).toMatch(/<UsageMeter \/>/);
    expect(read("client/src/components/UsageMeter.jsx")).toMatch(/api\.get\("\/usage\/me"\)/);
  });
});
