const path = require("path");
const { createMemoryStore } = require("../helpers/buildApp");

/**
 * A failed Claude translation must never be cached: not in the in-memory
 * text cache and not in the translations table. The next request tries
 * again. The cache key is a hash of the whole text, so two texts that only
 * differ after the first 100 characters never share a result.
 */
describe("Translation failures are not cached", () => {
  let store, translation, voiceService, fetchMock, chat, alice, bob, carol, msg;
  const savedKey = process.env.ANTHROPIC_API_KEY;
  const savedFetch = global.fetch;

  const ok = (text) => Promise.resolve({ ok: true, json: () => Promise.resolve({ content: [{ type: "text", text }], stop_reason: "end_turn" }) });
  const fail = (status = 529) => Promise.resolve({ ok: false, status, json: () => Promise.resolve({}) });

  beforeEach(async () => {
    jest.resetModules();
    process.env.ANTHROPIC_API_KEY = "test-key";
    store = createMemoryStore();
    jest.doMock(path.resolve(__dirname, "../../server/db/store.js"), () => store, { virtual: false });
    fetchMock = jest.fn();
    global.fetch = fetchMock;
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    translation = require("../../server/modules/translation/translation.service");
    voiceService = require("../../server/modules/voice/voice.service");

    alice = await store.createUser({ email: "ta@t.io", passwordHash: "x", displayName: "Alice", primaryLang: "en" });
    bob = await store.createUser({ email: "tb@t.io", passwordHash: "x", displayName: "Bob", primaryLang: "tr" });
    carol = await store.createUser({ email: "tc@t.io", passwordHash: "x", displayName: "Carol", primaryLang: "de" });
    chat = await store.createChat({ type: "group", name: "G", createdBy: alice.id });
    await store.addChatMember({ chatId: chat.id, userId: alice.id, role: "owner", receiveLang: "en" });
    await store.addChatMember({ chatId: chat.id, userId: bob.id, receiveLang: "tr" });
    await store.addChatMember({ chatId: chat.id, userId: carol.id, receiveLang: "de" });
    msg = await store.createMessage({ chatId: chat.id, senderId: alice.id, type: "text", content: "Hello" });
  });

  afterEach(() => {
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = savedKey;
    global.fetch = savedFetch;
    jest.restoreAllMocks();
  });

  test("send-time failure: no DB row, no cache, recipient gets no fake translation; retry succeeds", async () => {
    fetchMock.mockImplementation(() => fail());
    const failures = [];
    const r1 = await translation.translateForRecipients(msg.id, "Hello", "en", chat.id, alice.id, { failures });
    expect(r1[bob.id]).toBeUndefined();
    expect(r1[carol.id]).toBeUndefined();
    expect(failures.sort()).toEqual(["de", "tr"]);
    expect(await store.getMessageTranslations(msg.id)).toHaveLength(0);
    expect(translation._textCache.size).toBe(0);

    fetchMock.mockImplementation(() => ok("Merhaba"));
    const r2 = await translation.translateForRecipients(msg.id, "Hello", "en", chat.id, alice.id);
    expect(r2[bob.id].translatedText).toBe("Merhaba");
    expect((await store.findTranslation(msg.id, "tr")).translatedText).toBe("Merhaba");
  });

  test("one language fails, the other succeeds → only the good one is stored", async () => {
    fetchMock.mockImplementation((_url, opts) =>
      JSON.parse(opts.body).messages[0].content.includes("to Turkish") ? ok("Merhaba") : fail());
    const failures = [];
    const r = await translation.translateForRecipients(msg.id, "Hello", "en", chat.id, alice.id, { failures });
    expect(r[bob.id].translatedText).toBe("Merhaba");
    expect(r[carol.id]).toBeUndefined();
    expect(failures).toEqual(["de"]);
    expect(await store.findTranslation(msg.id, "de")).toBeFalsy();
  });

  test("translate() failure rejects with 503 and is not cached", async () => {
    fetchMock.mockImplementationOnce(() => Promise.reject(new Error("network down")));
    await expect(translation.translate("Good night", "en", "tr")).rejects.toMatchObject({ statusCode: 503 });
    expect(translation._textCache.size).toBe(0);
    fetchMock.mockImplementationOnce(() => ok("İyi geceler"));
    await expect(translation.translate("Good night", "en", "tr")).resolves.toMatchObject({ translatedText: "İyi geceler" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("empty model response counts as a failure", async () => {
    fetchMock.mockImplementation(() => ok("   "));
    await expect(translation.translate("Hi", "en", "tr")).rejects.toMatchObject({ statusCode: 503 });
    expect(translation._textCache.size).toBe(0);
  });

  test("translateMessage failure: 503, no DB row", async () => {
    fetchMock.mockImplementation(() => fail(500));
    await expect(translation.translateMessage(msg.id, "tr", bob.id)).rejects.toMatchObject({ statusCode: 503 });
    expect(await store.getMessageTranslations(msg.id)).toHaveLength(0);
  });

  test("voice retranslate failure does not overwrite the stored translation", async () => {
    const voice = await store.createMessage({
      chatId: chat.id, senderId: alice.id, type: "voice", content: "Hello",
      metadata: { originalTranscript: "Hello", senderLang: "en" },
    });
    await store.createTranslation({ messageId: voice.id, sourceLang: "en", targetLang: "tr", translatedText: "Merhaba" });
    fetchMock.mockImplementation(() => fail());
    await expect(voiceService.retranslate(voice.id, bob.id, chat.id)).rejects.toMatchObject({ statusCode: 503 });
    expect((await store.findTranslation(voice.id, "tr")).translatedText).toBe("Merhaba");
  });

  test("cache key covers the whole text: same first 100 chars and length → separate translations", async () => {
    const head = "a".repeat(100);
    fetchMock.mockImplementationOnce(() => ok("first")).mockImplementationOnce(() => ok("second"));
    const a = await translation.translate(`${head}XY`, "en", "tr");
    const b = await translation.translate(`${head}ZW`, "en", "tr");
    expect(a.translatedText).toBe("first");
    expect(b.translatedText).toBe("second");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Same full text → served from cache
    const again = await translation.translate(`${head}XY`, "en", "tr");
    expect(again.translatedText).toBe("first");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("cache keys contain a hash, not the message text", async () => {
    fetchMock.mockImplementation(() => ok("Merhaba dünya"));
    await translation.translate("my private sentence", "en", "tr");
    const [key] = [...translation._textCache.keys()];
    expect(key).toMatch(/^[0-9a-f]{64}\|en\|tr$/);
  });
});
