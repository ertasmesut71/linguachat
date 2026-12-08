const crypto = require("crypto");
const config = require("../../config");
const store = require("../../db/store");
const ApiError = require("../../utils/ApiError");
const { callClaude, outputBudget } = require("../../utils/claude");
const usage = require("../usage/usage.service");

const LANG_NAMES = {
  en:"English",tr:"Turkish",es:"Spanish",fr:"French",de:"German",
  ja:"Japanese",zh:"Chinese",ar:"Arabic",ko:"Korean",pt:"Portuguese",
  ru:"Russian",hi:"Hindi",it:"Italian",nl:"Dutch",pl:"Polish",
  sv:"Swedish",da:"Danish",fi:"Finnish",no:"Norwegian",el:"Greek",
  cs:"Czech",ro:"Romanian",hu:"Hungarian",th:"Thai",vi:"Vietnamese",
  id:"Indonesian",ms:"Malay",uk:"Ukrainian",
};

function langName(code) { return LANG_NAMES[code] || code; }

class TranslationService {
  constructor() {
    this._textCache = new Map();
    this._inflight = new Map();
  }

  /**
   * Translate a message for all recipients at send time.
   * @param {string} messageId
   * @param {string} content
   * @param {string} senderLang
   * @param {string} chatId
   * @param {string} senderId — EXPLICITLY skip this user
   * @param {object} [opts]
   * @param {boolean} [opts.forceTranslate=false] — translate even when autoTranslate is off
   *   (used for voice messages: the transcript should always be translated if languages differ)
   * @param {object} [opts.quota] — filled in: `skipped` (target languages left untranslated
   *   because the sender's quota or the daily budget ran out), `code`, `warning` (80% crossed)
   * @returns {{ [recipientUserId]: { translatedText, sourceLang, targetLang } }}
   *
   * The sender pays: each language actually sent to the model counts (cache hits do not).
   * If the sender has any quota left, every language is translated.
   */
  async translateForRecipients(messageId, content, senderLang, chatId, senderId, opts = {}) {
    const { forceTranslate = false, failures, quota = {} } = opts; // failures: optional array, gets each failed targetLang
    const members = await store.getChatMembers(chatId);
    const results = {};
    const tasks = [];

    for (const member of members) {
      // Explicit sender skip — never translate for the person who sent the message
      if (member.userId === senderId) continue;

      const membership = await store.findChatMember(chatId, member.userId);
      if (!membership) continue;
      // Voice messages always translate if languages differ; text messages respect autoTranslate
      if (!forceTranslate && !membership.autoTranslate) continue;

      const receiveLang = await store.getEffectiveReceiveLang(chatId, member.userId);
      if (receiveLang === senderLang) continue;

      tasks.push({ userId: member.userId, targetLang: receiveLang });
    }

    // Deduplicate by target language
    const langGroups = {};
    for (const task of tasks) {
      if (!langGroups[task.targetLang]) langGroups[task.targetLang] = [];
      langGroups[task.targetLang].push(task.userId);
    }

    const gate = Object.keys(langGroups).length ? await usage.check(senderId, "translation") : { ok: true };
    quota.skipped = quota.skipped || [];
    const payer = { userId: senderId, check: false, onWarning: (w) => { quota.warning = w; } };

    const promises = Object.entries(langGroups).map(async ([targetLang, userIds]) => {
      const cached = await store.findTranslation(messageId, targetLang);
      if (cached) {
        for (const uid of userIds) results[uid] = { translatedText: cached.translatedText, sourceLang: senderLang, targetLang };
        return;
      }
      let translatedText = gate.ok ? null : this._fromCache(content, senderLang, targetLang);
      if (!gate.ok && translatedText === null) {
        quota.skipped.push(targetLang);
        quota.code = gate.code;
        return;
      }
      try {
        if (translatedText === null) translatedText = await this._translate(content, senderLang, targetLang, payer);
      } catch {
        // Failed translation: nothing stored; these recipients get the original text.
        if (Array.isArray(failures)) failures.push(targetLang);
        return;
      }
      await store.createTranslation({ messageId, sourceLang: senderLang, targetLang, translatedText });
      for (const uid of userIds) results[uid] = { translatedText, sourceLang: senderLang, targetLang };
    });

    await Promise.allSettled(promises);
    return results;
  }

  /**
   * @param {string} [payerId] — who pays if the text goes to the model (cache hits are free);
   *   their quota is checked first (429 when used up)
   */
  async translate(text, sourceLang, targetLang, payerId) {
    if (!text?.trim() || sourceLang === targetLang) return { translatedText: text, sourceLang, targetLang, cached: false };
    const translatedText = await this._translate(text, sourceLang, targetLang, payerId ? { userId: payerId, check: true } : null);
    return { translatedText, sourceLang, targetLang, cached: false };
  }

  // A recipient translating a message on demand pays for it.
  async translateMessage(messageId, targetLang, userId) {
    const msg = await this._messageForMember(messageId, userId);
    if (!msg) return null;
    const cached = await store.findTranslation(messageId, targetLang);
    if (cached) return cached;
    const sender = await store.findUserById(msg.senderId);
    const sourceLang = sender?.primaryLang || "en";
    if (sourceLang === targetLang) return null;
    const translatedText = await this._translate(msg.content, sourceLang, targetLang, { userId, check: true });
    return store.createTranslation({ messageId, sourceLang, targetLang, translatedText });
  }

  async getMessageTranslations(messageId, userId) {
    const msg = await this._messageForMember(messageId, userId);
    if (!msg) return [];
    return store.getMessageTranslations(messageId);
  }

  // The message, or null if it does not exist; 403 if the user is not in its chat.
  async _messageForMember(messageId, userId) {
    const msg = await store.findMessageById(messageId);
    if (!msg) return null;
    if (!(await store.findChatMember(msg.chatId, userId))) throw ApiError.forbidden("Not a member");
    return msg;
  }

  // ─── Internal ───

  _cacheKey(text, sourceLang, targetLang) {
    return `${crypto.createHash("sha256").update(text).digest("hex")}|${sourceLang}|${targetLang}`;
  }

  /** The cached translation, or null. Never calls the model. */
  _fromCache(text, sourceLang, targetLang) {
    const key = this._cacheKey(text, sourceLang, targetLang);
    return this._textCache.has(key) ? this._textCache.get(key) : null;
  }

  // Only successful translations reach the cache; a Claude failure throws (503).
  // payer: { userId, check, onWarning } — charged only when the text goes to the model;
  // with check: true their quota is checked first (QuotaError 429 when used up).
  async _translate(text, sourceLang, targetLang, payer = null) {
    const cacheKey = this._cacheKey(text, sourceLang, targetLang);
    if (this._textCache.has(cacheKey)) return this._textCache.get(cacheKey);
    if (this._inflight.has(cacheKey)) return this._inflight.get(cacheKey);
    if (payer?.check) await usage.assertAvailable(payer.userId, "translation");

    const promise = config.anthropic.apiKey
      ? this._claudeTranslate(text, sourceLang, targetLang)
      : this._mockTranslate(text, targetLang);

    this._inflight.set(cacheKey, promise);
    try {
      const result = await promise;
      if (this._textCache.size >= 500) this._textCache.delete(this._textCache.keys().next().value);
      this._textCache.set(cacheKey, result);
      if (payer?.userId) {
        const warning = await usage.charge(payer.userId, "translation", usage.translationUnits(text));
        if (warning && payer.onWarning) payer.onWarning(warning);
      }
      return result;
    } finally {
      this._inflight.delete(cacheKey);
    }
  }

  async _claudeTranslate(text, sourceLang, targetLang) {
    try {
      // Routine and frequent: low effort. Reads every text block (utils/claude.js).
      return await callClaude({
        content: `Translate from ${langName(sourceLang)} to ${langName(targetLang)}. Return ONLY the translated text, nothing else. Preserve tone, formality, and emoji.\n\n${text}`,
        // Output tied to the input: estimated input tokens × 3 + 100, at most 8,192.
        // A reply that starts repeating itself stops there instead of running to a fixed cap.
        maxTokens: outputBudget(text, { cap: 8192 }),
        effort: "low",
        label: "translate",
      });
    } catch (err) {
      console.error("Translation error:", err.message);
      throw ApiError.unavailable("Translation is temporarily unavailable");
    }
  }

  async _mockTranslate(text, targetLang) {
    await new Promise((r) => setTimeout(r, 100 + Math.random() * 200));
    return `[${targetLang.toUpperCase()}] ${text}`;
  }
}

module.exports = new TranslationService();
