import { useMemo, useSyncExternalStore } from "react";
import tr from "./tr";
import en from "./en";

/**
 * Interface language (TR/EN). Not the translation language: that is the user's
 * primaryLang. Small on purpose, no dependency:
 *
 *   const t = useT();                    // in components (re-renders on change)
 *   t("login.title")                     // → "Tekrar hoş geldiniz"
 *   t(key, { count: 3, name: "Ayşe" })   // {count} / {name} … are filled in
 *
 * Plural: with a numeric `count`, "<key>_one" / "<key>_other" are used when
 * they exist, else "<key>".
 *
 * Which language: the user's profile choice (users.ui_lang, "tr" | "en"), else
 * the device language (Turkish → tr, anything else → en). The last choice is
 * kept in localStorage so the sign-in page already uses it.
 *
 * Keys are flat ("area.name"). tr.js and en.js must have the same keys; a test
 * checks that, and that every t("…") key used in the code exists.
 */
export const DICTIONARIES = { tr, en };
export const UI_LANGS = ["tr", "en"];
const STORAGE_KEY = "linguachat_ui_lang";

export function deviceLang() {
  const nav = typeof navigator !== "undefined" ? navigator : null;
  const first = (nav?.languages && nav.languages[0]) || nav?.language || "";
  return String(first).toLowerCase().startsWith("tr") ? "tr" : "en";
}

function storedChoice() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return UI_LANGS.includes(v) ? v : null;
  } catch { return null; }
}

let current = storedChoice() || deviceLang();
const listeners = new Set();

function apply(lang) {
  if (typeof document !== "undefined") document.documentElement.lang = lang;
  if (lang === current) return;
  current = lang;
  listeners.forEach((fn) => fn());
}
apply(current);

export function getUiLang() { return current; }

/** choice: "tr" | "en" | null (null = follow the device language). */
export function setUiLang(choice) {
  const valid = UI_LANGS.includes(choice) ? choice : null;
  try {
    if (valid) localStorage.setItem(STORAGE_KEY, valid);
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* private mode: in-memory only */ }
  apply(valid || deviceLang());
}

// A choice made on the sign-in / sign-up pages (TR | EN), waiting to be saved
// to the profile once the user is signed in.
const PENDING_KEY = "linguachat_ui_lang_pending";

/**
 * TR | EN switch on the signed-out pages: applies now, kept on this device.
 * Only an actual change counts as the user's choice (clicking the language
 * already shown changes nothing).
 */
export function chooseUiLangSignedOut(lang) {
  if (!UI_LANGS.includes(lang) || lang === current) return;
  setUiLang(lang);
  try { localStorage.setItem(PENDING_KEY, lang); } catch { /* in-memory only */ }
}

/**
 * Apply the signed-in user's language (undefined = server did not send it: keep).
 * A language the user changed by hand on the sign-in / sign-up pages wins and is
 * returned so the caller saves it to the profile (null when the profile already
 * has it). Without one, the language saved in the profile applies; with neither,
 * the device language.
 */
export function applyUserUiLang(uiLang) {
  if (uiLang === undefined) return null;
  let pending = null;
  try {
    pending = localStorage.getItem(PENDING_KEY);
    localStorage.removeItem(PENDING_KEY);
  } catch { /* nothing pending */ }
  if (UI_LANGS.includes(pending)) { setUiLang(pending); return pending === uiLang ? null : pending; }
  if (UI_LANGS.includes(uiLang)) { setUiLang(uiLang); return null; }
  setUiLang(null);
  return null;
}

/** "{link}'ni okudum" → ["", "'ni okudum"]: put an element where {name} is. */
export function splitSlot(text, name) {
  const i = text.indexOf(`{${name}}`);
  return i < 0 ? [text, ""] : [text.slice(0, i), text.slice(i + name.length + 2)];
}

export function hasKey(key) {
  return Object.prototype.hasOwnProperty.call(DICTIONARIES[current], key)
    || Object.prototype.hasOwnProperty.call(en, key);
}

function lookup(dict, key) {
  return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
}

export function translate(lang, key, vars) {
  const dict = DICTIONARIES[lang] || en;
  let k = key;
  if (vars && typeof vars.count === "number") {
    const plural = `${key}_${vars.count === 1 ? "one" : "other"}`;
    if (lookup(dict, plural) !== undefined || lookup(en, plural) !== undefined) k = plural;
  }
  let text = lookup(dict, k) ?? lookup(en, k) ?? key;
  if (vars) text = text.replace(/\{(\w+)\}/g, (m, name) => (vars[name] ?? m));
  return text;
}

/** For code outside React (api client, stores). */
export function t(key, vars) { return translate(current, key, vars); }

/** A language's name in the interface language ("de" → "Almanca" / "German"). */
export function langName(code, lang = current) {
  const k = `lang.${code}`;
  return lookup(DICTIONARIES[lang] || en, k) ?? lookup(en, k) ?? String(code || "");
}

/** Date/time locale for the interface language. */
export function uiLocale(lang = current) { return lang === "tr" ? "tr-TR" : "en-GB"; }

/** Text for an API error: the translated `errors.<code>` when we have one, else the server's message. */
export function errorText(code, fallback) {
  return code && hasKey(`errors.${code}`) ? t(`errors.${code}`) : fallback;
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** React hook: returns t() for the current language and re-renders when it changes. */
export function useT() {
  const lang = useSyncExternalStore(subscribe, getUiLang, getUiLang);
  return useMemo(() => {
    const fn = (key, vars) => translate(lang, key, vars);
    fn.lang = lang;
    fn.langName = (code) => langName(code, lang);
    fn.locale = uiLocale(lang);
    return fn;
  }, [lang]);
}
