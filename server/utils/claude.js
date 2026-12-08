const config = require("../config");
const ApiError = require("./ApiError");

/**
 * One place that calls the Claude Messages API and reads the answer.
 *
 * Current models (e.g. claude-haiku-5-5) think by default, and the thinking
 * block comes back FIRST with empty text — so "content[0].text" is not the
 * answer. We join every `type: "text"` block and skip thinking blocks, then
 * check stop_reason: a refusal or an answer cut off by max_tokens before any
 * text is an explicit error, never an empty string (callers used to show a
 * mock reply then, as if no API key were set).
 *
 * Diagnostics: one warning line on a problem — label, model, stop_reason,
 * block types, token counts. Never prompt or answer text.
 */
class ClaudeError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ClaudeError";
    this.code = code; // "http" | "network" | "refusal" | "max_tokens" | "empty"
    Object.assign(this, details);
  }
}

/** Models that accept output_config.effort (Claude 5 family, Opus/Sonnet 4.6+). */
function supportsEffort(model) {
  const m = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:$|-)/.exec(String(model || ""));
  if (!m) return false;
  const major = Number(m[2]);
  const minor = m[3] === undefined ? 0 : Number(m[3]);
  return major >= 5 || (major === 4 && minor >= 6);
}

/**
 * Models that accept thinking: {type: "disabled"} at effort high or below
 * (platform.claude.com/docs/en/build-with-claude/thinking, "Configuring thinking" table).
 * Opus 5.5, Sonnet 5.5, Fable and Mythos reject it with a 400, so they get no thinking field.
 */
function acceptsThinkingDisabled(model) {
  return /^claude-(haiku-5-5|opus-5|sonnet-5|opus-4-[5-8]|sonnet-4-[56]|haiku-4-5)(?:$|-\d{8}$)/.test(String(model || ""));
}

/**
 * Rough, generous token count for a text before sending it: one token per CJK, kana,
 * hangul or Thai character, one per 2 characters of anything else (real counts are
 * lower for Latin scripts). Used only to size max_tokens, never for billing.
 */
function estimateTokens(text) {
  const s = String(text || "");
  const dense = (s.match(/[฀-๿぀-ヿ㐀-鿿가-힯豈-﫿]/g) || []).length;
  return dense + Math.ceil((s.length - dense) / 2);
}

/** max_tokens tied to the input: estimated tokens × factor + base, at most cap. */
function outputBudget(text, { factor = 3, base = 100, cap = 4096 } = {}) {
  return Math.min(cap, Math.ceil(estimateTokens(text) * factor) + base);
}

function textOf(data) {
  return (Array.isArray(data?.content) ? data.content : [])
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("")
    .trim();
}

function describe(label, data, extra = "") {
  const blocks = (Array.isArray(data?.content) ? data.content : []).map((b) => b?.type).join(",") || "none";
  const u = data?.usage || {};
  return `[claude] ${label}: model=${data?.model || config.anthropic.model} stop=${data?.stop_reason} blocks=${blocks} in=${u.input_tokens ?? "?"} out=${u.output_tokens ?? "?"}${extra}`;
}

/**
 * USD per million tokens, platform.claude.com/docs/en/about-claude/pricing (read 8 Dec 2026),
 * prompts up to 100,000 tokens. A model not listed here is logged with cost_usd=?.
 */
const PRICES = {
  "claude-haiku-5-5": { input: 0.10, output: 0.50, cacheWrite: 0.125, cacheRead: 0.01 },
};

/** Estimated cost of one call from its usage counts, or null for a model without a price. */
function estimateCostUsd(model, u = {}) {
  const p = PRICES[model];
  if (!p) return null;
  return ((u.input_tokens || 0) * p.input + (u.output_tokens || 0) * p.output
    + (u.cache_creation_input_tokens || 0) * p.cacheWrite + (u.cache_read_input_tokens || 0) * p.cacheRead) / 1e6;
}

/** One usage line per answered call: numbers only, never prompt or answer text. */
function usageLine(label, model, data) {
  const u = data?.usage || {};
  const cost = estimateCostUsd(model, u);
  return `[claude-usage] label=${label} model=${model} in=${u.input_tokens ?? 0} out=${u.output_tokens ?? 0}`
    + ` cache_write=${u.cache_creation_input_tokens ?? 0} cache_read=${u.cache_read_input_tokens ?? 0}`
    + ` stop=${data?.stop_reason ?? "none"} cost_usd=${cost === null ? "?" : cost.toFixed(6)}`;
}

/**
 * @param {object} opts
 * @param {Array|string} opts.content  user message content (string or content blocks)
 * @param {number} opts.maxTokens
 * @param {"low"|"medium"|"high"|"xhigh"|"max"} [opts.effort]  sent only to models that support it
 * @param {string} opts.label           short name for diagnostics ("translate", "doc-summary", …)
 * @returns {Promise<string>} the answer text (never empty)
 */
async function callClaude({ content, maxTokens, effort, label }) {
  const model = config.anthropic.model;
  const body = { model, max_tokens: maxTokens, messages: [{ role: "user", content }] };
  // Every call runs with thinking off and effort low: measured on Haiku 5.5 (8 Dec 2026),
  // same translation quality at lower cost. `effort` only overrides the level.
  if (supportsEffort(model)) body.output_config = { effort: effort || "low" };
  if (acceptsThinkingDisabled(model)) body.thinking = { type: "disabled" };

  let resp;
  try {
    resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": config.anthropic.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    console.warn(`[claude] ${label}: request failed (${err?.name || "Error"})`);
    throw new ClaudeError("network", `Claude request failed: ${err?.message || err}`);
  }
  if (!resp.ok) {
    console.warn(`[claude] ${label}: HTTP ${resp.status} model=${model}`);
    throw new ClaudeError("http", `Claude API ${resp.status}`, { status: resp.status });
  }

  const data = await resp.json();
  // Every answered call is billed (refusals and empty answers too), so log it before the checks.
  console.log(usageLine(label, model, data));
  // Today's API spend for the emergency brake (config/quotas.js). Never blocks the answer.
  const cost = estimateCostUsd(model, data?.usage);
  if (cost) require("../modules/usage/usage.service").recordSpend("anthropic", cost).catch(() => {});
  const text = textOf(data);
  if (data?.stop_reason === "refusal") {
    console.warn(describe(label, data, ` category=${data?.stop_details?.category ?? "none"}`));
    throw new ClaudeError("refusal", "Claude declined this request", { category: data?.stop_details?.category || null });
  }
  if (!text) {
    console.warn(describe(label, data, " — no text"));
    if (data?.stop_reason === "max_tokens") throw new ClaudeError("max_tokens", "Claude ran out of output tokens before answering");
    throw new ClaudeError("empty", "Claude returned no text");
  }
  if (data?.stop_reason === "max_tokens") console.warn(describe(label, data, " — answer cut off"));
  return text;
}

/** Turn a Claude failure into a clear API error for the user (`what`: "Summary", "OCR", …). */
function toApiError(err, what) {
  if (err instanceof ApiError) return err;
  if (err?.code === "refusal") return new ApiError(422, `${what}: the AI declined this request.`);
  if (err?.code === "max_tokens") return ApiError.unavailable(`${what}: the AI ran out of room before answering. Please try again.`);
  if (err?.code === "empty") return ApiError.unavailable(`${what}: the AI returned no answer. Please try again.`);
  return ApiError.unavailable(`${what}: the AI service is unavailable right now. Please try again.`);
}

module.exports = { callClaude, toApiError, textOf, supportsEffort, acceptsThinkingDisabled, ClaudeError, estimateCostUsd, usageLine, estimateTokens, outputBudget };
