const path = require("path");
const { createMemoryStore } = require("../helpers/buildApp");

/**
 * Reading Claude answers (server/utils/claude.js).
 *
 * Current models (claude-haiku-5-5) think by default and the thinking block
 * comes FIRST with empty text, so the answer is in a later text block. We read
 * every text block, skip thinking, check stop_reason, and with an API key set
 * a failure is a clear error, never a mock answer.
 */
describe("Claude response reading", () => {
  const saved = { key: process.env.ANTHROPIC_API_KEY, model: process.env.ANTHROPIC_MODEL, fetch: global.fetch };
  let fetchMock, warn;

  const reply = (content, stop_reason = "end_turn", extra = {}) => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ model: process.env.ANTHROPIC_MODEL, content, stop_reason, usage: { input_tokens: 10, output_tokens: 5 }, ...extra }),
  });
  const thinking = { type: "thinking", thinking: "", signature: "sig" };
  const text = (t) => ({ type: "text", text: t });
  const bodyOf = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body);

  function load(model = "claude-haiku-5-5", { media } = {}) {
    jest.resetModules();
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.ANTHROPIC_MODEL = model;
    const store = createMemoryStore();
    jest.doMock(path.resolve(__dirname, "../../server/db/store.js"), () => store);
    if (media) jest.doMock(path.resolve(__dirname, "../../server/modules/media/media.service.js"), () => media);
    return {
      store,
      claude: require("../../server/utils/claude"),
      ai: require("../../server/modules/ai/ai.service"),
      docs: require("../../server/modules/ai/documents.service"),
      translation: require("../../server/modules/translation/translation.service"),
    };
  }

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock;
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const [k, v] of [["ANTHROPIC_API_KEY", saved.key], ["ANTHROPIC_MODEL", saved.model]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    global.fetch = saved.fetch;
    jest.restoreAllMocks();
    jest.dontMock(path.resolve(__dirname, "../../server/modules/media/media.service.js"));
  });

  // ─── The reader ───

  test("thinking block first, then text → returns the text", async () => {
    const { claude } = load();
    fetchMock.mockImplementation(() => reply([thinking, text("Merhaba")]));
    await expect(claude.callClaude({ content: "x", maxTokens: 100, label: "t" })).resolves.toBe("Merhaba");
  });

  test("several text blocks are joined", async () => {
    const { claude } = load();
    fetchMock.mockImplementation(() => reply([text("Part one. "), thinking, text("Part two.")]));
    await expect(claude.callClaude({ content: "x", maxTokens: 100, label: "t" })).resolves.toBe("Part one. Part two.");
  });

  test("thinking only, stop max_tokens → max_tokens error", async () => {
    const { claude } = load();
    fetchMock.mockImplementation(() => reply([thinking], "max_tokens"));
    await expect(claude.callClaude({ content: "x", maxTokens: 100, label: "t" })).rejects.toMatchObject({ code: "max_tokens" });
  });

  test("refusal → refusal error even if some text came back", async () => {
    const { claude } = load();
    fetchMock.mockImplementation(() => reply([text("I can")], "refusal", { stop_details: { category: "cyber" } }));
    await expect(claude.callClaude({ content: "x", maxTokens: 100, label: "t" })).rejects.toMatchObject({ code: "refusal", category: "cyber" });
  });

  test("text cut off by max_tokens is still returned, with a warning", async () => {
    const { claude } = load();
    fetchMock.mockImplementation(() => reply([thinking, text("Half an ans")], "max_tokens"));
    await expect(claude.callClaude({ content: "x", maxTokens: 100, label: "t" })).resolves.toBe("Half an ans");
    expect(warn.mock.calls.join(" ")).toMatch(/cut off/);
  });

  test("effort is sent only to models that support it", () => {
    const { claude } = load();
    expect(claude.supportsEffort("claude-haiku-5-5")).toBe(true);
    expect(claude.supportsEffort("claude-opus-5-5")).toBe(true);
    expect(claude.supportsEffort("claude-sonnet-4-6")).toBe(true);
    expect(claude.supportsEffort("claude-opus-4-8")).toBe(true);
    expect(claude.supportsEffort("claude-sonnet-4-20250514")).toBe(false);
    expect(claude.supportsEffort("claude-sonnet-4-5")).toBe(false);
    expect(claude.supportsEffort("claude-haiku-4-5-20251001")).toBe(false);
    expect(claude.supportsEffort("")).toBe(false);
  });

  test("old model: no output_config in the request", async () => {
    const { translation } = load("claude-sonnet-4-20250514");
    fetchMock.mockImplementation(() => reply([text("Merhaba")]));
    await translation.translate("Hello", "en", "tr");
    expect(bodyOf().output_config).toBeUndefined();
    expect(bodyOf().thinking).toBeUndefined();
  });

  test("thinking is turned off only on models that accept it (docs table)", () => {
    const { claude } = load();
    for (const m of ["claude-haiku-5-5", "claude-opus-5", "claude-sonnet-5", "claude-opus-4-8", "claude-sonnet-4-6", "claude-haiku-4-5-20251001"]) {
      expect(claude.acceptsThinkingDisabled(m)).toBe(true);
    }
    for (const m of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-sonnet-4-20250514", ""]) {
      expect(claude.acceptsThinkingDisabled(m)).toBe(false);
    }
  });

  test("every call: thinking disabled and effort low, even without an effort argument", async () => {
    const { claude } = load();
    fetchMock.mockImplementation(() => reply([text("ok")]));
    await claude.callClaude({ content: "x", maxTokens: 100, label: "doc-summary" });
    expect(bodyOf()).toMatchObject({ thinking: { type: "disabled" }, output_config: { effort: "low" } });
  });

  test("diagnostic log has no prompt or answer text", async () => {
    const { translation } = load();
    fetchMock.mockImplementation(() => reply([thinking], "max_tokens"));
    await expect(translation.translate("my secret sentence", "en", "tr")).rejects.toMatchObject({ statusCode: 503 });
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toMatch(/\[claude\] translate: model=claude-haiku-5-5 stop=max_tokens blocks=thinking/);
    expect(logged).not.toMatch(/secret/);
  });

  // ─── Services ───

  test("translation: low effort, max_tokens from the input length, reads text after thinking", async () => {
    const { translation } = load();
    fetchMock.mockImplementation(() => reply([thinking, text("Merhaba")]));
    await expect(translation.translate("Hello", "en", "tr")).resolves.toMatchObject({ translatedText: "Merhaba" });
    expect(bodyOf()).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 109, output_config: { effort: "low" } }); // "Hello": 3 est. tokens × 3 + 100
  });

  describe("ai.service", () => {
    let ai, store, alice, chat;
    beforeEach(async () => {
      ({ ai, store } = load());
      alice = await store.createUser({ email: "a@t.io", passwordHash: "x", displayName: "Alice", primaryLang: "tr" });
      const bob = await store.createUser({ email: "b@t.io", passwordHash: "x", displayName: "Bob", primaryLang: "en" });
      chat = await store.createChat({ type: "direct", createdBy: alice.id });
      await store.addChatMember({ chatId: chat.id, userId: alice.id, receiveLang: "tr" });
      await store.addChatMember({ chatId: chat.id, userId: bob.id, receiveLang: "en" });
      await store.createMessage({ chatId: chat.id, senderId: bob.id, type: "text", content: "Shall we meet at 5?" });
    });

    test("smart replies: low effort, real replies after a thinking block", async () => {
      fetchMock.mockImplementation(() => reply([thinking, text('["Olur","5 uygun","Sonra yazarım"]')]));
      await expect(ai.getSmartReplies(chat.id, alice.id)).resolves.toEqual(["Olur", "5 uygun", "Sonra yazarım"]);
      expect(bodyOf().output_config).toEqual({ effort: "low" });
    });

    test("smart replies: API failure with a key → 503, not canned replies", async () => {
      fetchMock.mockImplementation(() => Promise.resolve({ ok: false, status: 529, json: () => Promise.resolve({}) }));
      await expect(ai.getSmartReplies(chat.id, alice.id)).rejects.toMatchObject({ statusCode: 503 });
    });

    test("grammar: low effort; empty answer → 503", async () => {
      fetchMock.mockImplementationOnce(() => reply([thinking, text("Merhaba dünya.")]));
      await expect(ai.fixGrammar("merhaba dunya", "tr")).resolves.toEqual({ corrected: "Merhaba dünya.", hasChanges: true });
      expect(bodyOf().output_config).toEqual({ effort: "low" });
      fetchMock.mockImplementationOnce(() => reply([thinking]));
      await expect(ai.fixGrammar("merhaba dunya", "tr")).rejects.toMatchObject({ statusCode: 503 });
    });

    test("chat summary: thinking off, low effort; refusal → 422", async () => {
      fetchMock.mockImplementationOnce(() => reply([thinking, text("• 5'te buluşma")]));
      await expect(ai.summarizeChat(chat.id, alice.id)).resolves.toBe("• 5'te buluşma");
      expect(bodyOf()).toMatchObject({ output_config: { effort: "low" }, thinking: { type: "disabled" } });
      fetchMock.mockImplementationOnce(() => reply([], "refusal"));
      await expect(ai.summarizeChat(chat.id, alice.id)).rejects.toMatchObject({ statusCode: 422 });
    });

    test("rewrite: failure with a key → 503, not the original text", async () => {
      fetchMock.mockImplementation(() => reply([thinking], "max_tokens"));
      await expect(ai.rewriteTone("hi", "formal", "en")).rejects.toMatchObject({ statusCode: 503 });
    });
  });

  describe("documents.service", () => {
    const media = {
      get: async (id) => (id === "img"
        ? { buffer: Buffer.from("fake"), contentType: "image/png", metadata: { originalName: "a.png" } }
        : { buffer: Buffer.from("Meeting on 5 May. Budget 300 TL."), contentType: "text/plain", metadata: { originalName: "notes.txt" } }),
    };

    test("summary: real text after thinking (no mock), 1500 tokens", async () => {
      const { docs } = load("claude-haiku-5-5", { media });
      fetchMock.mockImplementation(() => reply([thinking, text("Toplantı 5 Mayıs'ta.")]));
      const r = await docs.summarizeFile("doc", "tr");
      expect(r.summary).toBe("Toplantı 5 Mayıs'ta.");
      expect(r.summary).not.toMatch(/Mock summary/);
      expect(bodyOf().max_tokens).toBe(1500);
    });

    test("summary: thinking only + max_tokens → 503 with a clear message, not the mock", async () => {
      const { docs } = load("claude-haiku-5-5", { media });
      fetchMock.mockImplementation(() => reply([thinking], "max_tokens"));
      await expect(docs.summarizeFile("doc", "tr")).rejects.toMatchObject({ statusCode: 503, message: expect.stringMatching(/^Summary: /) });
    });

    test("ask: real answer; HTTP error → 503", async () => {
      const { docs } = load("claude-haiku-5-5", { media });
      fetchMock.mockImplementationOnce(() => reply([thinking, text("300 TL")]));
      await expect(docs.askFile("doc", "Budget?", "tr")).resolves.toMatchObject({ answer: "300 TL" });
      fetchMock.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) }));
      await expect(docs.askFile("doc", "Budget?", "tr")).rejects.toMatchObject({ statusCode: 503 });
    });

    test("OCR: reads text after thinking and splits the sections", async () => {
      const { docs } = load("claude-haiku-5-5", { media });
      fetchMock.mockImplementation(() => reply([thinking, text("EXTRACTED TEXT:\nHello\n\n---\n\nTRANSLATION (Turkish):\nMerhaba")]));
      await expect(docs.ocrImage("img", "tr")).resolves.toMatchObject({ extracted: "Hello", translated: "Merhaba" });
      expect(bodyOf().messages[0].content[0].type).toBe("image");
    });
  });
});
