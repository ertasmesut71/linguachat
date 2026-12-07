/**
 * Finds hard-coded user-facing text in a client source file (i18n checks).
 * Looks at:
 *  - JSX text between tags:            <span>Saved Messages</span>
 *  - UI attributes:                    placeholder="…" title="…" aria-label="…" alt="…"
 *  - strings shown to the user:        setError("…"), confirm("…"), alert("…"), toast("…")
 * Text without letters (emoji, numbers, punctuation) and the brand name are allowed.
 */
const LETTER = /[A-Za-zÇĞİÖŞÜçğıöşü]/;
// Brand and product names, the interface languages' own names (shown as is in the
// language picker), a config variable name and the sample pairing code.
const ALLOWED = new Set([
  "Interlisan", "TR", "EN", "Plus", "KVKK", "PDF", "OCR", "AI", "QR", "Google",
  "Türkçe", "English", "VITE_GOOGLE_CLIENT_ID", "ABCD1234",
]);

function stripComments(src) {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`])\/\/.*$/gm, (m, p) => p + " ".repeat(m.length - p.length));
}

function lineOf(src, index) {
  return src.slice(0, index).split("\n").length;
}

function allowed(text) {
  const s = text.trim();
  if (!LETTER.test(s)) return true;
  return s.split(/[\s·|/—–-]+/).every((w) => !LETTER.test(w) || ALLOWED.has(w));
}

function findHardcodedText(source) {
  const src = stripComments(source);
  const hits = [];
  // JSX text: a ">" that ends a tag (not "=>" or "->"), then text, then "<" or "{".
  for (const m of src.matchAll(/((?<![=-])>)([^<>{}]+)(?=[<{])/g)) {
    const text = m[2];
    if (!LETTER.test(text) || allowed(text)) continue;
    // Skip JS that only looks like text (e.g. generics, comparisons).
    if (/[;=()]|=>|&&|\|\|/.test(text) || /^\s*[:?&|]/.test(text)) continue;
    hits.push({ line: lineOf(src, m.index + m[1].length), text: text.trim().replace(/\s+/g, " ") });
  }
  for (const m of src.matchAll(/\b(placeholder|title|aria-label|alt|label)="([^"]*)"/g)) {
    if (allowed(m[2])) continue;
    hits.push({ line: lineOf(src, m.index), text: `${m[1]}="${m[2]}"` });
  }
  // Sentence-like strings chosen in expressions: cond ? "Saved Messages" : …, x || "Unknown"
  for (const m of src.matchAll(/(\?|:|\|\||\?\?|return|\s=)\s*(["'])((?:(?!\2)[^\\\n])+)\2/g)) {
    const s = m[3];
    if (allowed(s)) continue;
    if (/^[\sa-z0-9-]+$/.test(s)) continue; // class names: " is-hidden", "btn btn-primary"
    if (/var\(|\dpx|%|#[0-9a-f]{3}|^\/|https?:|\.(png|svg|js|jsx)$/i.test(s) && !/\s[a-zçğıöşü]/.test(s)) continue;
    if (/^[a-z0-9_.:/-]+$/.test(s) || /^[A-Z0-9_]+$/.test(s)) continue; // code values: "image/png", "GET"
    if (/var\(|\dpx|rgba?\(|cubic-bezier|solid |\bauto\b|^(flex|none|block|center|inline|pointer|hidden|nowrap)/.test(s)) continue;
    if (/\d(\.\d+)?(s|ms|deg)\b|\b(ease|ease-in|ease-out|linear|infinite)\b|[a-z-]+\(\d/.test(s)) continue; // CSS animation / filter
    if (/,\s*(sans-serif|serif|monospace)$/.test(s)) continue; // CSS font-family list
    if (!/^[^a-z]*[A-ZÇĞİÖŞÜ]|\s/.test(s)) continue; // a single lowercase word is a code value
    hits.push({ line: lineOf(src, m.index), text: `${m[1]} ${m[2]}${s}${m[2]}` });
  }
  for (const m of src.matchAll(/\b(set\w*Error|confirm|alert|showToast|__linguachat_toast|toast)\(\s*(["'`])((?:(?!\2).)*)\2/g)) {
    if (allowed(m[3].replace(/\$\{[^}]*\}/g, ""))) continue;
    hits.push({ line: lineOf(src, m.index), text: `${m[1]}(${m[2]}${m[3]}${m[2]})` });
  }
  return hits;
}

module.exports = { findHardcodedText };
