const config = require("../../config");
const store = require("../../db/store");
const documentsService = require("./documents.service");
const ApiError = require("../../utils/ApiError");
const { callClaude, toApiError, outputBudget } = require("../../utils/claude");

// Input limits (cost): smart replies read each message up to 500 characters; summary
// and tasks read the newest messages up to 30,000 characters in total.
const SMART_REPLY_MSG_CHARS = 500;
const CHAT_CONTEXT_CHARS = 30_000;

/** The newest lines whose total length fits in maxChars, oldest first. */
function newestLines(lines, maxChars = CHAT_CONTEXT_CHARS) {
  const out = [];
  let total = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const len = lines[i].length + 1;
    if (total + len > maxChars) {
      if (!out.length) out.unshift(lines[i].slice(0, maxChars)); // a single line longer than the limit
      break;
    }
    total += len;
    out.unshift(lines[i]);
  }
  return out;
}

class AiService {
  /**
   * Generate 3 contextual smart reply suggestions based on recent messages.
   */
  async getSmartReplies(chatId, userId, { count = 3 } = {}) {
    const membership = await store.findChatMember(chatId, userId);
    if (!membership) throw ApiError.forbidden("Not a member");
    const messages = await store.listMessages(chatId, { limit: 8, forUserId: userId });
    if (messages.length === 0) return [];

    const user = await store.findUserById(userId);
    const userLang = user?.primaryLang || "en";

    const context = [];
    for (const msg of messages) {
      const sender = await store.findUserById(msg.senderId);
      context.push(`${sender?.displayName || "Unknown"}: ${String(msg.content || "").slice(0, SMART_REPLY_MSG_CHARS)}`);
    }

    const prompt = `Given this chat conversation:\n${context.join("\n")}\n\nGenerate exactly ${count} short, natural reply suggestions that "${user?.displayName}" might send next. Write them in ${this._langName(userLang)}. Return ONLY a JSON array of ${count} strings. No markdown, no explanation. Example: ["reply1","reply2","reply3"]`;

    if (!config.anthropic.apiKey) {
      return this._mockSmartReplies(userLang);
    }

    // Routine and frequent: low effort. With a key, never fall back to canned replies.
    let text;
    try {
      text = await this._callClaude(prompt, 300, { effort: "low", label: "smart-replies" });
    } catch (err) {
      throw toApiError(err, "Smart replies");
    }
    try {
      const parsed = JSON.parse(text.replace(/```json|```/g, "").trim());
      return Array.isArray(parsed) ? parsed.slice(0, count) : [];
    } catch {
      return []; // the model answered, but not with a JSON array
    }
  }

  /**
   * Generate a concise summary of a chat conversation.
   */
  async summarizeChat(chatId, userId, { maxMessages = 50 } = {}) {
    const membership = await store.findChatMember(chatId, userId);
    if (!membership) throw ApiError.forbidden("Not a member");

    const messages = await store.listMessages(chatId, { limit: maxMessages, forUserId: userId });
    if (messages.length === 0) return "No messages to summarize.";

    const user = await store.findUserById(userId);
    const userLang = user?.primaryLang || "en";

    const lines = [];
    for (const msg of messages) {
      const sender = await store.findUserById(msg.senderId);
      const type = msg.type === "voice" ? " [voice]"
        : msg.type === "image" ? " [image]"
        : msg.type === "video" ? " [video]"
        : msg.type === "file" ? " [file]"
        : "";
      lines.push(`${sender?.displayName || "Unknown"}${type}: ${msg.content}`);
    }

    const prompt = `Summarize this chat conversation in ${this._langName(userLang)}. Write 3-5 concise bullet points covering the key topics, decisions, and action items. Be specific, not generic.\n\nConversation:\n${newestLines(lines).join("\n")}`;

    if (!config.anthropic.apiKey) {
      return `• ${messages.length} messages exchanged between participants\n• Topics discussed include the content of the conversation\n• [Set ANTHROPIC_API_KEY for real AI summaries]`;
    }

    try {
      return await this._callClaude(prompt, 800, { label: "chat-summary" }); // 3-5 bullet points
    } catch (err) {
      throw toApiError(err, "Summary");
    }
  }

  /**
   * Rewrite a message in a different tone.
   * Supported tones: formal, casual, professional, enthusiastic, concise, polite, friendly, warm.
   */
  async rewriteTone(text, tone, lang) {
    if (!text?.trim()) return text;

    const toneDescriptions = {
      formal:       "formal and professional, suitable for business communication",
      casual:       "casual and friendly, like texting a close friend",
      professional: "polished and diplomatic, suitable for colleagues",
      enthusiastic: "energetic and enthusiastic, showing excitement",
      concise:      "extremely brief and to the point, minimal words",
      polite:       "very polite and courteous, with respectful language",
      friendly:     "friendly and approachable, like writing to a friendly colleague",
      warm:         "warm, personable, and caring, with a human touch and genuine feeling",
    };

    const toneDesc = toneDescriptions[tone] || tone;
    const prompt = `Rewrite this message in a ${toneDesc} tone in ${this._langName(lang)}. Return ONLY the rewritten text, nothing else.\n\nOriginal: "${text}"`;

    if (!config.anthropic.apiKey) {
      return `[${tone.toUpperCase()}] ${text}`;
    }

    try {
      return await this._callClaude(prompt, outputBudget(text), { label: "rewrite" }); // about as long as the input
    } catch (err) {
      throw toApiError(err, "Rewrite");
    }
  }

  /**
   * Fix grammar and spelling in a message.
   */
  async fixGrammar(text, lang) {
    if (!text?.trim()) return { corrected: text, hasChanges: false };

    const prompt = `Fix any grammar, spelling, or punctuation errors in this ${this._langName(lang)} text. If the text is already correct, return it unchanged. Return ONLY the corrected text, nothing else. Do not add explanations.\n\nText: "${text}"`;

    if (!config.anthropic.apiKey) {
      return { corrected: text, hasChanges: false };
    }

    let corrected;
    try {
      corrected = await this._callClaude(prompt, outputBudget(text), { effort: "low", label: "grammar" });
    } catch (err) {
      throw toApiError(err, "Grammar check");
    }
    return {
      corrected: corrected.trim(),
      hasChanges: corrected.trim() !== text.trim(),
    };
  }

  /**
   * Extract action items (tasks, to-dos, follow-ups) from a recent chat.
   * Delegates to documents.service for the actual Claude call.
   */
  async extractChatTasks(chatId, userId, { maxMessages = 60 } = {}) {
    const membership = await store.findChatMember(chatId, userId);
    if (!membership) throw ApiError.forbidden("Not a member");

    const messages = await store.listMessages(chatId, { limit: maxMessages, forUserId: userId });
    if (messages.length === 0) return [];

    const user = await store.findUserById(userId);
    const userLang = user?.primaryLang || "en";

    const lines = [];
    for (const msg of messages) {
      if (msg.type === "system") continue;
      const sender = await store.findUserById(msg.senderId);
      lines.push(`${sender?.displayName || "Unknown"}: ${msg.content}`);
    }

    return documentsService.extractTasksFromText(newestLines(lines).join("\n"), userLang);
  }

  // ─── Internal ───

  // Reads every text block (thinking skipped); throws on refusal / no text (utils/claude.js).
  async _callClaude(prompt, maxTokens, { effort, label = "ai" } = {}) {
    return callClaude({ content: prompt, maxTokens, effort, label });
  }

  _langName(code) {
    const names = { en:"English",tr:"Turkish",es:"Spanish",fr:"French",de:"German",ja:"Japanese",zh:"Chinese",ar:"Arabic",ko:"Korean",pt:"Portuguese",ru:"Russian",hi:"Hindi",it:"Italian",nl:"Dutch" };
    return names[code] || code;
  }

  _mockSmartReplies(lang) {
    const mocks = {
      en: ["Sounds good!", "Let me check and get back to you.", "Thanks for the update!"],
      tr: ["Kulağa hoş geliyor!", "Kontrol edip döneyim.", "Güncelleme için teşekkürler!"],
      es: ["¡Suena bien!", "Déjame revisar y te aviso.", "¡Gracias por la actualización!"],
      fr: ["Ça a l'air bien !", "Je vérifie et je reviens vers toi.", "Merci pour la mise à jour !"],
      ja: ["いいですね！", "確認して折り返します。", "更新ありがとうございます！"],
      zh: ["听起来不错！", "我查一下再回复你。", "谢谢更新！"],
    };
    return mocks[lang] || mocks.en;
  }
}

module.exports = new AiService();
module.exports.newestLines = newestLines;
