#!/usr/bin/env node
/**
 * Measures what the app's Claude calls cost, from the token counts the API returns.
 * Meant for the Render Shell (the API key is already in the environment):
 *
 *   node server/scripts/measure-cost.js
 *
 * What it does
 * - Sends the app's own prompts (same wording and settings as translation.service.js
 *   and ai.service.js) to claude-haiku-5-5 with fixed SAMPLE texts written in this file.
 * - Each case runs twice: "current" (the app's settings today: thinking on by default,
 *   effort as in the app) and "off" (thinking: {type: "disabled"}, effort "low").
 *   Claude Haiku 5.5 accepts thinking "disabled" at effort high or below
 *   (platform.claude.com/docs/en/build-with-claude/thinking).
 * - Prints token counts and the cost in USD per call, then a summary.
 * - For translations it also prints both translations of the sample text side by
 *   side, so quality can be compared.
 *
 * What it never does
 * - It never prints the API key, never reads the database, never loads the app's
 *   config or store, and never touches user data: all inputs are the samples below.
 *
 * Prices (USD per million tokens), platform.claude.com/docs/en/about-claude/pricing,
 * read 8 Dec 2026: Claude Haiku 5.5 input $0.10, output $0.50 (prompts up to 100,000 tokens).
 */
"use strict";

const MODEL = process.env.MEASURE_MODEL || "claude-haiku-5-5";
const PRICE_PER_MTOK = { input: 0.10, output: 0.50, cacheWrite: 0.125, cacheRead: 0.01 };

// ─── Prompts: keep identical to the app (checked by tests/server/cost-measurement.test.js) ───

const LANG_NAMES = { en: "English", tr: "Turkish", ja: "Japanese" };

// translation.service.js _claudeTranslate — maxTokens 4096, effort "low"
const translatePrompt = (text, sourceLang, targetLang) =>
  `Translate from ${LANG_NAMES[sourceLang]} to ${LANG_NAMES[targetLang]}. Return ONLY the translated text, nothing else. Preserve tone, formality, and emoji.\n\n${text}`;

// ai.service.js getSmartReplies — maxTokens 1024, effort "low"
const smartRepliesPrompt = (context, userName, lang) =>
  `Given this chat conversation:\n${context.join("\n")}\n\nGenerate exactly 3 short, natural reply suggestions that "${userName}" might send next. Write them in ${LANG_NAMES[lang]}. Return ONLY a JSON array of 3 strings. No markdown, no explanation. Example: ["reply1","reply2","reply3"]`;

// ai.service.js fixGrammar — maxTokens 2000, effort "low"
const grammarPrompt = (text, lang) =>
  `Fix any grammar, spelling, or punctuation errors in this ${LANG_NAMES[lang]} text. If the text is already correct, return it unchanged. Return ONLY the corrected text, nothing else. Do not add explanations.\n\nText: "${text}"`;

// ai.service.js rewriteTone ("formal") — maxTokens 2000, no effort (model default)
const rewritePrompt = (text, lang) =>
  `Rewrite this message in a formal and professional, suitable for business communication tone in ${LANG_NAMES[lang]}. Return ONLY the rewritten text, nothing else.\n\nOriginal: "${text}"`;

// ─── Samples (written for this script; not user data) ───

const SAMPLES = {
  short: "Merhaba, yarın akşam yemeğe gelir misin? 😊",
  medium: "Selam Ayşe, toplantı notlarını şimdi gönderdim. Müşteri teslim tarihini iki hafta ertelemek istiyor ama bütçede değişiklik yok. Pazartesi sabah 10'da kısa bir görüşme yapıp planı güncelleyelim mi? Bu arada sunum dosyasındaki grafikleri de yenilemen gerekecek, eski rakamlar kalmış.",
  long: ("Geçen hafta yaptığımız saha ziyaretinde üretim hattındaki gecikmelerin asıl nedeninin tedarikçiden gelen parçaların kalite kontrolünde beklemesi olduğunu gördük. Depo ekibi her sevkiyatı tek tek kontrol ettiği için hat ortalama dört saat duruyor. Önerimiz, güvenilir tedarikçiler için örneklem kontrolüne geçmek ve kontrolü sevkiyat gelmeden önce tedarikçinin tesisinde yapmak. ".repeat(3)).slice(0, 1000),
};
const GRAMMAR_SAMPLE = "Yarın ki toplantıya gelemiyecem, cünkü doktor randevum var. Notları bana gönderirmisin?";
const CHAT = [
  "Elif: Merhaba, yarın akşam yemeğe gelir misin? 😊",
  "Mehmet: Çok isterim ama işten geç çıkabilirim.",
  "Elif: Sorun değil, 8 gibi başlarız.",
  "Mehmet: Tamam, bir şey getireyim mi?",
  "Elif: Tatlı getirirsen süper olur!",
  "Mehmet: Anlaştık, baklava alırım.",
  "Elif: Harika, adresi mesaj atarım.",
  "Mehmet: Teşekkürler, görüşürüz!",
];

// ─── API call ───

async function call(body) {
  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) return { error: `HTTP ${resp.status} ${data?.error?.type || ""}`.trim() };
  const u = data.usage || {};
  const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
  return {
    input: u.input_tokens || 0,
    output: u.output_tokens || 0,
    cacheWrite: u.cache_creation_input_tokens || 0,
    cacheRead: u.cache_read_input_tokens || 0,
    thinkingBlocks: (data.content || []).filter((b) => b.type === "thinking").length,
    stop: data.stop_reason,
    text,
  };
}

function costUsd(r) {
  return (r.input * PRICE_PER_MTOK.input + r.output * PRICE_PER_MTOK.output
    + r.cacheWrite * PRICE_PER_MTOK.cacheWrite + r.cacheRead * PRICE_PER_MTOK.cacheRead) / 1e6;
}

// current = the app's settings; off = thinking disabled, effort "low"
function bodies(prompt, maxTokens, currentEffort) {
  const base = { model: MODEL, max_tokens: maxTokens, messages: [{ role: "user", content: prompt }] };
  const current = currentEffort ? { ...base, output_config: { effort: currentEffort } } : base;
  const off = { ...base, thinking: { type: "disabled" }, output_config: { effort: "low" } };
  return { current, off };
}

const fmt = (n) => `$${n.toFixed(6)}`;
const pad = (s, n) => String(s).padEnd(n);

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.log("ANTHROPIC_API_KEY is not set in this environment. Nothing was sent.");
    process.exit(1);
  }
  console.log(`Model: ${MODEL}   Prices per million tokens: input $${PRICE_PER_MTOK.input}, output $${PRICE_PER_MTOK.output}\n`);

  const cases = [];
  for (const [size, text] of Object.entries(SAMPLES)) {
    for (const target of ["en", "ja"]) {
      cases.push({ name: `translate ${size} (${text.length} chars) TR→${target.toUpperCase()}`, kind: "translate", ...bodies(translatePrompt(text, "tr", target), 4096, "low") });
    }
  }
  cases.push({ name: "smart replies (8 messages)", kind: "ai", ...bodies(smartRepliesPrompt(CHAT, "Elif", "tr"), 1024, "low") });
  cases.push({ name: "grammar", kind: "ai", ...bodies(grammarPrompt(GRAMMAR_SAMPLE, "tr"), 2000, "low") });
  cases.push({ name: "tone (formal)", kind: "ai", ...bodies(rewritePrompt(SAMPLES.medium, "tr"), 2000, null) });

  const rows = [];
  for (const c of cases) {
    const cur = await call(c.current);
    const off = await call(c.off);
    rows.push({ name: c.name, kind: c.kind, cur, off });

    console.log(`── ${c.name}`);
    for (const [label, r] of [["current", cur], ["off    ", off]]) {
      if (r.error) { console.log(`   ${label}  ${r.error}`); continue; }
      console.log(`   ${label}  in ${pad(r.input, 6)} out ${pad(r.output, 6)} thinking blocks ${r.thinkingBlocks}  stop ${pad(r.stop, 10)} cost ${fmt(costUsd(r))}`);
    }
    if (c.kind === "translate" && !cur.error && !off.error) {
      console.log(`   translation (current): ${cur.text}`);
      console.log(`   translation (off)    : ${off.text}`);
    }
    console.log("");
  }

  console.log("Summary (USD per call)");
  console.log(`${pad("case", 42)} ${pad("current", 11)} ${pad("off", 11)} saving`);
  for (const { name, cur, off } of rows) {
    if (cur.error || off.error) { console.log(`${pad(name, 42)} error`); continue; }
    const a = costUsd(cur), b = costUsd(off);
    console.log(`${pad(name, 42)} ${pad(fmt(a), 11)} ${pad(fmt(b), 11)} ${a > 0 ? Math.round((1 - b / a) * 100) : 0}%`);
  }
}

main().catch((err) => {
  console.log(`Measurement failed: ${err?.name || "Error"}`);
  process.exit(1);
});
