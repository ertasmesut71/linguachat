/**
 * Push notification texts in the recipient's interface language (TR/EN).
 *
 * Language: the user's saved choice (users.ui_lang); without one, Turkish for a
 * Turkish primaryLang and English otherwise (the app itself then follows the
 * device language, which the server cannot see).
 */
const TEXTS = {
  tr: {
    missedCall: "📞 Cevapsız arama",
    incomingCall: "📞 Gelen arama",
    photo: "📷 Fotoğraf",
    video: "🎥 Video",
    file: "📎 Dosya",
    fileNamed: "📎 Dosya: {name}",
    voice: "🎤 Sesli mesaj",
    newMessage: "Yeni mesaj",
  },
  en: {
    missedCall: "📞 Missed call",
    incomingCall: "📞 Incoming call",
    photo: "📷 Photo",
    video: "🎥 Video",
    file: "📎 File",
    fileNamed: "📎 File: {name}",
    voice: "🎤 Voice message",
    newMessage: "New message",
  },
};

function pushLang(user) {
  if (user?.uiLang === "tr" || user?.uiLang === "en") return user.uiLang;
  return String(user?.primaryLang || "").toLowerCase().startsWith("tr") ? "tr" : "en";
}

function pushText(lang, key, vars) {
  const text = (TEXTS[lang] || TEXTS.tr)[key] ?? TEXTS.tr[key] ?? key;
  return vars ? text.replace(/\{(\w+)\}/g, (m, n) => (vars[n] ?? m)) : text;
}

module.exports = { pushLang, pushText, TEXTS };
