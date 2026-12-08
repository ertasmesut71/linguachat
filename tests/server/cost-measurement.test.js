const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const request = require("supertest");
const { buildApp } = require("../helpers/buildApp");

/**
 * Cost measurement and limits:
 * - every answered Claude call logs one usage line: numbers only, never text;
 * - server/scripts/measure-cost.js uses the app's own prompts, reads the key only
 *   from the environment, never prints it and touches neither DB nor app config;
 * - voice messages: free 1 min, Plus 2 min (duration and audio size both checked);
 * - document text sent to the model is capped at 150,000 characters.
 */

const ROOT = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("Claude usage logging", () => {
  const config = require("../../server/config");
  const { callClaude, estimateCostUsd } = require("../../server/utils/claude");
  let savedFetch, savedModel, logSpy;

  beforeEach(() => {
    savedFetch = global.fetch;
    savedModel = config.anthropic.model;
    config.anthropic.model = "claude-haiku-5-5";
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    global.fetch = savedFetch;
    config.anthropic.model = savedModel;
    logSpy.mockRestore();
  });

  const reply = (data) => { global.fetch = jest.fn(async () => ({ ok: true, json: async () => data })); };

  test("cost from Haiku 5.5 prices; unknown model → null", () => {
    // 1,000 in × $0.10 + 500 out × $0.50 + 2,000 cache read × $0.01, per million
    expect(estimateCostUsd("claude-haiku-5-5", { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000 }))
      .toBeCloseTo(0.00037, 10);
    expect(estimateCostUsd("some-other-model", { input_tokens: 1000 })).toBeNull();
  });

  test("an answered call logs label, token counts and cost, without prompt or answer text", async () => {
    reply({ model: "claude-haiku-5-5", stop_reason: "end_turn", content: [{ type: "text", text: "SECRET-ANSWER" }],
      usage: { input_tokens: 120, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } });
    const text = await callClaude({ content: "SECRET-PROMPT", maxTokens: 100, effort: "low", label: "translate" });
    expect(text).toBe("SECRET-ANSWER");

    const lines = logSpy.mock.calls.map((c) => c.join(" ")).filter((l) => l.startsWith("[claude-usage]"));
    expect(lines).toEqual(["[claude-usage] label=translate model=claude-haiku-5-5 in=120 out=40 cache_write=0 cache_read=0 stop=end_turn cost_usd=0.000032"]);
    expect(lines[0]).not.toMatch(/SECRET/);
  });

  test("a refused call is billed too, so it is logged as well", async () => {
    reply({ stop_reason: "refusal", content: [], usage: { input_tokens: 50, output_tokens: 5 } });
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await expect(callClaude({ content: "x", maxTokens: 100, label: "grammar" })).rejects.toMatchObject({ code: "refusal" });
    console.warn.mockRestore();
    expect(logSpy.mock.calls.some((c) => String(c[0]).startsWith("[claude-usage] label=grammar") && /in=50 out=5/.test(c[0]))).toBe(true);
  });
});

describe("measure-cost.js", () => {
  const SCRIPT = "server/scripts/measure-cost.js";
  const src = read(SCRIPT);

  test("uses the same prompt wording as the app", () => {
    const translation = read("server/modules/translation/translation.service.js");
    const ai = read("server/modules/ai/ai.service.js");
    const docs = read("server/modules/ai/documents.service.js");
    // multi-line prompts: compare the whole template between the backticks
    const template = (s, start) => { const i = s.indexOf(start); return s.slice(i, s.indexOf("`", i)); };
    for (const start of ["Extract a list of action items", "You are summarizing a document", "You are answering questions about a document", "Extract ALL visible text from this image"]) {
      const appText = template(docs, start).replace(/langName\(targetLang\)/g, "L").replace(/\$\{(body|question|text)\}/g, "$$$1");
      const scriptText = template(src, start).replace(/LANG_NAMES\[lang\]/g, "L").replace(/\$\{(body|question|text)\}/g, "$$$1");
      expect(appText.length).toBeGreaterThan(100);
      expect(scriptText).toBe(appText);
    }
    const pairs = [
      [ai, "Write 3-5 concise bullet points covering the key topics, decisions, and action items. Be specific, not generic.\\n\\nConversation:\\n"],
      [translation, "Return ONLY the translated text, nothing else. Preserve tone, formality, and emoji.\\n\\n"],
      [ai, "short, natural reply suggestions that"],
      [ai, "No markdown, no explanation. Example: [\"reply1\",\"reply2\",\"reply3\"]"],
      [ai, "text. If the text is already correct, return it unchanged. Return ONLY the corrected text, nothing else. Do not add explanations.\\n\\nText: "],
      [ai, "Return ONLY the rewritten text, nothing else.\\n\\nOriginal: "],
      [ai, "formal and professional, suitable for business communication"],
    ];
    for (const [appSrc, snippet] of pairs) {
      expect(appSrc).toContain(snippet);
      expect(src).toContain(snippet);
    }
  });

  test("loads nothing from the app, no DB, no dotenv; keys are only sent as headers", () => {
    const requires = src.match(/require\([^)]*\)/g) || [];
    expect(requires.every((r) => /^require\("node:[a-z]+"\)$/.test(r))).toBe(true);
    expect(src).not.toMatch(/prisma|DATABASE_URL|dotenv/i);
    const keyUses = src.split("\n").filter((l) => /(ANTHROPIC|OPENAI)_API_KEY/.test(l) && !l.trim().startsWith("*"));
    expect(keyUses.length).toBeGreaterThanOrEqual(6);
    expect(keyUses.every((l) => /"x-api-key": process\.env|Bearer \$\{process\.env\.OPENAI_API_KEY\}`|if \(!process\.env\.|is not set/.test(l))).toBe(true);
  });

  test("measures with the app's settings: thinking disabled, effort low", () => {
    expect(src).toMatch(/output_config: \{ effort: "low" \}/);
    expect(src).toMatch(/off: \{ \.\.\.base, thinking: \{ type: "disabled" \} \}/);
  });

  test("without a key it sends nothing and exits with a short note", () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, SCRIPT)], {
      env: { ...process.env, ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "" }, encoding: "utf8", timeout: 20000,
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/ANTHROPIC_API_KEY is not set/);
    expect(r.stdout).toMatch(/OPENAI_API_KEY is not set/);
  });
});

describe("Voice message length", () => {
  const { checkVoiceLength, maxVoiceSeconds } = require("../../server/utils/voiceLimits");
  const free = { subscriptionStatus: null };
  const plus = { subscriptionStatus: "active" };

  test("free 60 s, Plus 120 s, a little rounding allowed", () => {
    expect(maxVoiceSeconds(free)).toBe(60);
    expect(maxVoiceSeconds(plus)).toBe(120);
    expect(checkVoiceLength(free, 61, 1000)).toBeNull();
    expect(checkVoiceLength(free, 75, 1000)).toEqual({ maxSeconds: 60 });
    expect(checkVoiceLength(plus, 115, 1000)).toBeNull();
    expect(checkVoiceLength(plus, 130, 1000)).toEqual({ maxSeconds: 120 });
  });

  test("a large file with a small claimed duration is rejected by size", () => {
    expect(checkVoiceLength(free, 5, 3 * 1024 * 1024)).toEqual({ maxSeconds: 60 });
    expect(checkVoiceLength(plus, 5, 3 * 1024 * 1024)).toEqual({ maxSeconds: 120 });
    expect(checkVoiceLength(plus, 5, 2 * 1024 * 1024)).toBeNull();
  });

  test("REST upload: 413 over the limit, Plus gets 2 minutes", async () => {
    const { app, store } = buildApp();
    const r = await request(app).post("/api/auth/register")
      .send({ kvkkAccepted: true, termsAccepted: true, ageConfirmed: true, email: "vl@t.io", password: "Pass1234!", displayName: "VL" });
    const auth = { Authorization: `Bearer ${r.body.data.accessToken}` };
    const audio = Buffer.from("fake-audio").toString("base64");
    const up = (duration) => request(app).post("/api/voice/upload").set(auth).send({ audio, mimeType: "audio/webm", duration });

    expect((await up(60)).status).toBe(201);
    expect((await up(90)).status).toBe(413);
    await store.updateUser(r.body.data.user.id, { subscriptionStatus: "active" });
    expect((await up(90)).status).toBe(201);
    expect((await up(150)).status).toBe(413);
  });

  test("socket voice:send checks the length before the audio is processed", () => {
    const src = read("server/ws/socketServer.js");
    const handler = src.slice(src.indexOf("async function handleVoiceSend"), src.indexOf("processVoiceMessage("));
    expect(handler).toMatch(/checkVoiceLength\(await store\.findUserById\(userId\), duration, audioBuffer\.length\)/);
    expect(handler).toMatch(/code: "VOICE_TOO_LONG"/);
  });

  test("the recorder stops by itself at the limit (free 60, Plus 120)", () => {
    const hook = read("client/src/hooks/useVoiceRecorder.js");
    expect(hook).toMatch(/if \(seconds >= maxSeconds\) stopRef\.current\(\)/);
    expect(read("client/src/components/chat/VoiceRecorder.jsx")).toMatch(/useIsPlus\(\) \? 120 : 60/);
  });
});

test("document text sent to the model is capped at 150,000 characters", () => {
  expect(read("server/modules/ai/documents.service.js")).toMatch(/const MAX_EXTRACT_CHARS = 150_000;/);
});
