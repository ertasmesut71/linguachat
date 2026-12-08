#!/usr/bin/env node
/**
 * Measures what the app's paid API calls cost, from the usage the APIs return.
 * Meant for the Render Shell (the API keys are already in the environment):
 *
 *   node server/scripts/measure-cost.js                  everything (Claude + speech-to-text)
 *   node server/scripts/measure-cost.js --only=claude    Claude calls only
 *   node server/scripts/measure-cost.js --only=stt       Whisper vs gpt-transcribe only
 *   node server/scripts/measure-cost.js --with-thinking  also run each Claude case with thinking on
 *
 * Claude part
 * - Sends the app's own prompts (same wording and max_tokens as translation.service.js,
 *   ai.service.js and documents.service.js) to claude-haiku-5-5 with fixed SAMPLES written
 *   in this file, with the app's settings: thinking: {type: "disabled"}, effort "low".
 *   Claude Haiku 5.5 accepts thinking "disabled" at effort high or below
 *   (platform.claude.com/docs/en/build-with-claude/thinking).
 * - Prints token counts, the measured cost, and a worst case (same input, output at max_tokens).
 * - --with-thinking runs each case a second time with thinking on (the model default) and
 *   prints both translations side by side.
 *
 * Speech-to-text part (needs OPENAI_API_KEY)
 * - Makes fixed Turkish sample sentences into speech with OpenAI text-to-speech, then
 *   transcribes the audio with whisper-1 and gpt-transcribe, and prints both transcripts,
 *   the word error rate against the known text, and the cost at the per-minute prices.
 *   Synthetic speech is clean; real phone recordings are harder for both models.
 *
 * What it never does
 * - It never prints an API key, never reads the database, never loads the app's config
 *   or store, and never touches user data: all inputs are the samples below.
 *
 * Prices, read 8 Dec 2026:
 * - Claude Haiku 5.5, USD per million tokens (platform.claude.com/docs/en/about-claude/pricing):
 *   input $0.10, output $0.50 (prompts up to 100,000 tokens).
 * - OpenAI transcription per minute (developers.openai.com/api/docs/pricing):
 *   Whisper $0.006, gpt-transcribe $0.0045. whisper-1 shuts down 26 Feb 2027
 *   (developers.openai.com/api/docs/guides/speech-to-text).
 */
"use strict";

const zlib = require("node:zlib");

const MODEL = process.env.MEASURE_MODEL || "claude-haiku-5-5";
const PRICE_PER_MTOK = { input: 0.10, output: 0.50, cacheWrite: 0.125, cacheRead: 0.01 };
const STT_PRICE_PER_MIN = { "whisper-1": 0.006, "gpt-transcribe": 0.0045 };
const ARGS = process.argv.slice(2);
const ONLY = (ARGS.find((a) => a.startsWith("--only=")) || "").slice(7);
const WITH_THINKING = ARGS.includes("--with-thinking");

// ─── Prompts: keep identical to the app (checked by tests/server/cost-measurement.test.js) ───

const LANG_NAMES = { en: "English", tr: "Turkish", ja: "Japanese" };

// translation.service.js _claudeTranslate — maxTokens outputBudget(text, { cap: 8192 })
const translatePrompt = (text, sourceLang, targetLang) =>
  `Translate from ${LANG_NAMES[sourceLang]} to ${LANG_NAMES[targetLang]}. Return ONLY the translated text, nothing else. Preserve tone, formality, and emoji.\n\n${text}`;

// ai.service.js getSmartReplies — maxTokens 300 (each message up to 500 chars)
const smartRepliesPrompt = (context, userName, lang) =>
  `Given this chat conversation:\n${context.join("\n")}\n\nGenerate exactly 3 short, natural reply suggestions that "${userName}" might send next. Write them in ${LANG_NAMES[lang]}. Return ONLY a JSON array of 3 strings. No markdown, no explanation. Example: ["reply1","reply2","reply3"]`;

// ai.service.js fixGrammar — maxTokens outputBudget(text)
const grammarPrompt = (text, lang) =>
  `Fix any grammar, spelling, or punctuation errors in this ${LANG_NAMES[lang]} text. If the text is already correct, return it unchanged. Return ONLY the corrected text, nothing else. Do not add explanations.\n\nText: "${text}"`;

// ai.service.js rewriteTone ("formal") — maxTokens outputBudget(text)
const rewritePrompt = (text, lang) =>
  `Rewrite this message in a formal and professional, suitable for business communication tone in ${LANG_NAMES[lang]}. Return ONLY the rewritten text, nothing else.\n\nOriginal: "${text}"`;

// ai.service.js summarizeChat (last 50 messages, newest 30,000 chars) — maxTokens 800
const chatSummaryPrompt = (lines, lang) =>
  `Summarize this chat conversation in ${LANG_NAMES[lang]}. Write 3-5 concise bullet points covering the key topics, decisions, and action items. Be specific, not generic.\n\nConversation:\n${lines.join("\n")}`;

// documents.service.js extractTasksFromText (chat tasks: last 60 messages, newest 30,000 chars) — maxTokens 1500
const tasksPrompt = (text, lang) => `Extract a list of action items (tasks, to-dos, follow-ups) from the text below.

Return ONLY a JSON array. Each element must have:
  - task (string, in ${LANG_NAMES[lang]})
  - owner (string or null — who owns the task if mentioned)
  - dueDate (string or null — ISO date or natural-language date if mentioned)
  - priority ("high" | "medium" | "low" | null)

If there are no tasks, return [].

Do NOT include explanations, preamble, or markdown. JSON only.

Text:
${text}`;

// documents.service.js summarizeFile — maxTokens 1500
const docSummaryPrompt = (body, lang) => `You are summarizing a document for a chat user.

Write a concise summary in ${LANG_NAMES[lang]}. Structure:

1. A single-sentence headline describing what this document is.
2. 4–7 bullet points covering the most important points, decisions, figures, dates, or arguments.
3. One short line at the end labeled "Action items:" listing any tasks, deadlines, or follow-ups that are explicitly mentioned. Write "Action items: (none)" if there are no tasks.

Be specific, not generic. Quote important numbers/dates/names verbatim. Do not invent content that is not in the document.

Document contents:
${body}`;

// documents.service.js askFile — maxTokens 1000
const docAskPrompt = (body, question, lang) => `You are answering questions about a document on behalf of a chat user.

RULES:
- Use ONLY information that appears in the document. Do not invent facts.
- If the document does not contain the answer, say so clearly in ${LANG_NAMES[lang]}.
- Answer in ${LANG_NAMES[lang]} regardless of the document's original language.
- Keep answers focused and short. Quote or cite specific numbers/dates/names when relevant.

Document contents:
${body}

User's question:
${question}`;

// documents.service.js ocrImage — maxTokens 4000
const ocrPrompt = (lang) => `Extract ALL visible text from this image exactly as it appears, preserving line breaks where meaningful.

Then, on a new section after a line of three dashes (---), translate the extracted text into ${LANG_NAMES[lang]}. If the original text is already in ${LANG_NAMES[lang]}, write "(already in ${LANG_NAMES[lang]})" in the translation section.

Output format:

EXTRACTED TEXT:
<verbatim text from image>

---

TRANSLATION (${LANG_NAMES[lang]}):
<translated text or marker>`;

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
const WORK_LINES = [
  "Ayşe: Müşteri sunumu cuma günü saat 14:00'te, slaytları perşembeye kadar bitirelim.",
  "Can: Bütçe tablosunu ben güncellerim, son rakamları muhasebeden bekliyorum.",
  "Ayşe: Teklif metnini hukuk ekibine de göndermemiz lazım, sözleşme maddeleri değişti.",
  "Deniz: Test ortamı salı günü hazır olur, ardından iki gün kabul testi yaparız.",
  "Can: Tedarikçiyle görüştüm, teslimat 15 Ocak'a kaydı, planı buna göre güncelleyelim.",
  "Deniz: Kullanıcı kılavuzunun Türkçe ve İngilizce sürümlerini ben hazırlarım.",
  "Ayşe: Toplantı notlarını herkesle paylaştım, eksik bir şey varsa yazın lütfen.",
  "Can: Haftaya pazartesi yönetime kısa bir durum raporu sunmamız gerekiyor.",
  "Deniz: Sunucu maliyetleri beklenenden yüksek çıktı, alternatif fiyat teklifleri alalım.",
  "Ayşe: Tamam, en geç çarşamba akşamı üç teklifi karşılaştıran bir tablo hazırlayalım.",
];
const chatLines = (n) => Array.from({ length: n }, (_, i) => WORK_LINES[i % WORK_LINES.length]);
const DOC_PARAGRAPHS = [
  "Madde {n}. Taraflar, işbu sözleşme kapsamında yazılım geliştirme, bakım ve destek hizmetlerinin {n}. dönem için belirlenen takvime göre yürütüleceğini kabul eder.",
  "Proje bütçesi {n}. aşama için 125.000 TL olarak belirlenmiştir; ek talepler yazılı onay alınmadan işleme konulmaz ve faturalar 30 gün içinde ödenir.",
  "Teslim tarihi gecikirse yüklenici, gecikilen her gün için toplam bedelin binde biri oranında cezai şart öder; mücbir sebepler bu hükmün dışındadır.",
  "Toplantı notu {n}: Satış ekibi bölgesel hedeflerin %12 artırılmasını önerdi, finans ekibi nakit akışı tablosunun Mart sonuna kadar güncellenmesini istedi.",
  "Gizlilik yükümlülüğü sözleşmenin bitiminden sonra beş yıl devam eder; kişisel veriler KVKK'ya uygun olarak işlenir ve yalnızca hizmet amacıyla saklanır.",
];
const DOC_SAMPLE = (() => {
  let s = "";
  for (let n = 1; s.length < 150_000; n++) s += DOC_PARAGRAPHS[n % DOC_PARAGRAPHS.length].replaceAll("{n}", String(n)) + "\n";
  return s.slice(0, 150_000); // the app's MAX_EXTRACT_CHARS
})();
const STT_SAMPLES = [
  "Merhaba Ayşe, toplantıyı yarın saat on buçuğa aldık. Müşteri teslim tarihini iki hafta ertelemek istiyor ama bütçede değişiklik yok.",
  "Kadıköy'deki şubeye 3 Mart Pazartesi günü uğrayacağım. Faturadaki 1.250 lira tutarını ve KDV oranını bir kez daha kontrol eder misin?",
  "Ya bugün trafik inanılmazdı, köprüde kırk dakika bekledim. Akşam erken çıkabilirsem seni ararım, belki bir kahve içeriz.",
];

/** A page-sized grayscale PNG (1240×1754, A4 at 150 dpi) with text-like dark bands. */
function samplePagePng() {
  const w = 1240, h = 1754;
  const raw = Buffer.alloc((w + 1) * h, 255);
  let seed = 7;
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0; // filter: none
    const inLine = y > 120 && y < h - 120 && (y % 36) < 16;
    if (!inLine) continue;
    for (let x = 100; x < w - 100; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      if ((x % 90) < 76 && seed % 3 === 0) raw[y * (w + 1) + 1 + x] = 30;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// ─── Claude ───

// Same as utils/claude.js estimateTokens / outputBudget (checked by the tests).
function estimateTokens(text) {
  const s = String(text || "");
  const dense = (s.match(/[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/g) || []).length;
  return dense + Math.ceil((s.length - dense) / 2);
}
function outputBudget(text, { factor = 3, base = 100, cap = 4096 } = {}) {
  return Math.min(cap, Math.ceil(estimateTokens(text) * factor) + base);
}


async function callClaude(body) {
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

function costUsd(r, output = r.output) {
  return (r.input * PRICE_PER_MTOK.input + output * PRICE_PER_MTOK.output
    + r.cacheWrite * PRICE_PER_MTOK.cacheWrite + r.cacheRead * PRICE_PER_MTOK.cacheRead) / 1e6;
}

// off = the app's settings (thinking disabled, effort low); on = model default thinking, effort low
function bodies(content, maxTokens) {
  const base = { model: MODEL, max_tokens: maxTokens, messages: [{ role: "user", content }], output_config: { effort: "low" } };
  return { off: { ...base, thinking: { type: "disabled" } }, on: base };
}

const fmt = (n) => `$${n.toFixed(6)}`;
const pad = (s, n) => String(s).padEnd(n);

async function measureClaude() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.log("ANTHROPIC_API_KEY is not set in this environment. No Claude call was sent.\n");
    return false;
  }
  console.log(`Claude — model ${MODEL}, thinking off, effort low. Prices per million tokens: input $${PRICE_PER_MTOK.input}, output $${PRICE_PER_MTOK.output}`);
  console.log("worst = same input, output at max_tokens\n");

  const cases = [];
  const add = (name, content, maxTokens, kind = "ai") => cases.push({ name, kind, maxTokens, ...bodies(content, maxTokens) });
  for (const [size, text] of Object.entries(SAMPLES)) {
    for (const target of ["en", "ja"]) add(`translate ${size} (${text.length} chars) TR→${target.toUpperCase()}`, translatePrompt(text, "tr", target), outputBudget(text, { cap: 8192 }), "translate");
  }
  add("smart replies (8 messages)", smartRepliesPrompt(CHAT, "Elif", "tr"), 300);
  add(`grammar (${GRAMMAR_SAMPLE.length} chars)`, grammarPrompt(GRAMMAR_SAMPLE, "tr"), outputBudget(GRAMMAR_SAMPLE));
  add(`tone formal (${SAMPLES.medium.length} chars)`, rewritePrompt(SAMPLES.medium, "tr"), outputBudget(SAMPLES.medium));
  add("chat summary (50 messages)", chatSummaryPrompt(chatLines(50), "tr"), 800);
  add("tasks (60 messages)", tasksPrompt(chatLines(60).join("\n"), "tr"), 1500);
  add(`document summary (${DOC_SAMPLE.length} chars)`, docSummaryPrompt(DOC_SAMPLE, "tr"), 1500);
  add(`document question (${DOC_SAMPLE.length} chars)`, docAskPrompt(DOC_SAMPLE, "Teslim gecikirse ceza oranı nedir?", "tr"), 1000);
  add("OCR + translation (A4 page image)", [
    { type: "image", source: { type: "base64", media_type: "image/png", data: samplePagePng().toString("base64") } },
    { type: "text", text: ocrPrompt("en") },
  ], 4000);

  const rows = [];
  for (const c of cases) {
    const off = await callClaude(c.off);
    const on = WITH_THINKING ? await callClaude(c.on) : null;
    rows.push({ ...c, off, on });

    console.log(`── ${c.name}`);
    for (const [label, r] of [["off", off], ["on ", on]]) {
      if (!r) continue;
      if (r.error) { console.log(`   ${label}  ${r.error}`); continue; }
      console.log(`   ${label}  in ${pad(r.input, 6)} out ${pad(r.output, 6)} thinking blocks ${r.thinkingBlocks}  stop ${pad(r.stop, 10)} cost ${fmt(costUsd(r))}  worst ${fmt(costUsd(r, c.maxTokens))}`);
    }
    if (c.kind === "translate" && on && !on.error && !off.error) {
      console.log(`   translation (thinking off): ${off.text}`);
      console.log(`   translation (thinking on) : ${on.text}`);
    }
    console.log("");
  }

  console.log("Claude summary (USD per call, thinking off)");
  console.log(`${pad("case", 44)} ${pad("in", 7)} ${pad("out", 6)} ${pad("cost", 11)} ${pad("worst", 11)}${WITH_THINKING ? " thinking on" : ""}`);
  for (const { name, off, on, maxTokens } of rows) {
    if (off.error) { console.log(`${pad(name, 44)} ${off.error}`); continue; }
    const onCol = on ? (on.error ? ` ${on.error}` : ` ${fmt(costUsd(on))}`) : "";
    console.log(`${pad(name, 44)} ${pad(off.input, 7)} ${pad(off.output, 6)} ${pad(fmt(costUsd(off)), 11)} ${pad(fmt(costUsd(off, maxTokens)), 11)}${onCol}`);
  }
  console.log("");
  return true;
}

// ─── Speech-to-text ───

function normalizeWords(s) {
  return s.toLocaleLowerCase("tr").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
}

/** Word error rate: word-level edit distance / reference word count. */
function wordErrorRate(reference, hypothesis) {
  const r = normalizeWords(reference), h = normalizeWords(hypothesis);
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return r.length ? prev[h.length] / r.length : 0;
}

async function speak(text) {
  const resp = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: "marin", input: text, response_format: "mp3" }),
  });
  if (!resp.ok) return { error: `text-to-speech HTTP ${resp.status}` };
  return { audio: Buffer.from(await resp.arrayBuffer()) };
}

async function transcribe(model, audio, withLanguage = true) {
  const form = new FormData();
  form.append("file", new Blob([audio], { type: "audio/mpeg" }), "sample.mp3");
  form.append("model", model);
  if (model === "whisper-1") {
    form.append("language", "tr"); // as the app sends it
    form.append("response_format", "verbose_json"); // for the audio duration
  } else if (withLanguage) {
    form.append("languages[]", "tr"); // gpt-transcribe takes `languages` instead of `language`
  }
  const resp = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: form,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) return { error: `HTTP ${resp.status} ${data?.error?.type || ""}`.trim() };
  return { text: (data.text || "").trim(), duration: data.duration, usage: data.usage };
}

async function measureStt() {
  if (!process.env.OPENAI_API_KEY) {
    console.log("OPENAI_API_KEY is not set in this environment. No speech-to-text call was sent.\n");
    return false;
  }
  console.log("Speech-to-text — synthetic Turkish speech (gpt-4o-mini-tts), whisper-1 vs gpt-transcribe\n");
  const totals = { "whisper-1": { errors: 0, words: 0 }, "gpt-transcribe": { errors: 0, words: 0 } };
  let seconds = 0;

  for (const [i, reference] of STT_SAMPLES.entries()) {
    console.log(`── sample ${i + 1}: ${reference}`);
    const tts = await speak(reference);
    if (tts.error) { console.log(`   ${tts.error}\n`); continue; }

    const whisper = await transcribe("whisper-1", tts.audio);
    let gpt = await transcribe("gpt-transcribe", tts.audio);
    if (gpt.error && gpt.error.startsWith("HTTP 400")) {
      console.log(`   gpt-transcribe with a language hint: ${gpt.error}; trying again without one`);
      gpt = await transcribe("gpt-transcribe", tts.audio, false);
    }
    if (typeof whisper.duration === "number") seconds += whisper.duration;

    const words = normalizeWords(reference).length;
    for (const [model, r] of [["whisper-1", whisper], ["gpt-transcribe", gpt]]) {
      if (r.error) { console.log(`   ${pad(model, 15)} ${r.error}`); continue; }
      const wer = wordErrorRate(reference, r.text);
      totals[model].errors += wer * words;
      totals[model].words += words;
      console.log(`   ${pad(model, 15)} WER ${(wer * 100).toFixed(1)}%  ${r.text}`);
    }
    console.log("");
  }

  console.log("Speech-to-text summary");
  const minutes = seconds / 60;
  for (const [model, t] of Object.entries(totals)) {
    const wer = t.words ? `${((t.errors / t.words) * 100).toFixed(1)}%` : "n/a";
    console.log(`${pad(model, 15)} word error rate ${pad(wer, 7)} $${STT_PRICE_PER_MIN[model]}/min  this run ${fmt(minutes * STT_PRICE_PER_MIN[model])} (${seconds.toFixed(1)} s audio)`);
  }
  console.log("");
  return true;
}

async function main() {
  const ran = [];
  if (ONLY !== "stt") ran.push(await measureClaude());
  if (ONLY !== "claude") ran.push(await measureStt());
  if (!ran.some(Boolean)) process.exit(1);
}

main().catch((err) => {
  console.log(`Measurement failed: ${err?.name || "Error"}`);
  process.exit(1);
});
