const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { findHardcodedText } = require("../helpers/uiTextScan");

/**
 * 6b — every screen's texts come from the TR/EN dictionaries (t()).
 * Each finished area adds its files here; the scanner fails on any JSX text,
 * UI attribute or user-facing string that is still hard-coded.
 */
const root = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

function loadDict(lang) {
  const src = read(`client/src/i18n/${lang}.js`);
  const body = src.slice(src.indexOf("export default") + "export default".length).trim().replace(/;\s*$/, "");
  return vm.runInNewContext(`(${body})`);
}
const tr = loadDict("tr");
const en = loadDict("en");

const AREAS = {
  "auth pages": [
    "client/src/App.jsx",
    "client/src/pages/LoginPage.jsx",
    "client/src/pages/RegisterPage.jsx",
    "client/src/pages/ForgotPasswordPage.jsx",
    "client/src/pages/ResetPasswordPage.jsx",
    "client/src/pages/QRLoginPage.jsx",
    "client/src/components/ui/AuthLangSwitch.jsx",
  ],
  "(a) sidebar and chat list": [
    "client/src/components/AppLayout.jsx",
    "client/src/components/chat/ChatList.jsx",
    "client/src/components/ui/LanguageSelect.jsx",
    "client/src/lib/callText.js",
  ],
  "(b) chat screen, bubbles, input": [
    "client/src/components/chat/ChatView.jsx",
    "client/src/components/chat/MessageBubble.jsx",
    "client/src/components/chat/MessageInput.jsx",
    "client/src/components/chat/TypingIndicator.jsx",
    "client/src/components/chat/TranslationBadge.jsx",
    "client/src/components/chat/SmartReplies.jsx",
    "client/src/components/chat/VoiceRecorder.jsx",
    "client/src/components/chat/MediaUpload.jsx",
    "client/src/components/chat/AiToolbar.jsx",
    "client/src/components/ui/ImageViewer.jsx",
    "client/src/store/chatStore.js",
    "client/src/hooks/useVoiceRecorder.js",
  ],
  "(c) right panels": [
    "client/src/components/chat/ChatSettings.jsx",
    "client/src/components/chat/SearchPanel.jsx",
    "client/src/components/chat/SummaryPanel.jsx",
    "client/src/components/chat/DocChatPanel.jsx",
  ],
  "(d) profile, contacts, groups, payment": [
    "client/src/pages/ProfilePage.jsx",
    "client/src/components/ContactImportModal.jsx",
    "client/src/components/chat/CreateGroupModal.jsx",
    "client/src/components/PlusPromo.jsx",
    "client/src/pages/PaymentSuccess.jsx",
    "client/src/pages/PaymentCancel.jsx",
    "client/src/pages/ScanQRPage.jsx",
    "client/src/pages/PricingPage.jsx",
    "client/src/pages/TermsPage.jsx",
    "client/src/components/TermsGate.jsx",
    "client/src/pages/AdminPage.jsx",
    "client/src/lib/push.js",
    "client/src/lib/deviceContacts.js",
    "client/src/store/authStore.js",
    "client/src/hooks/useForm.js",
  ],
  "(e) call screens and notices": [
    "client/src/components/call/CallOverlay.jsx",
    "client/src/components/chat/LiveVoice.jsx",
    "client/src/store/callStore.js",
    "client/src/api/client.js",
    "client/src/components/ErrorBoundary.jsx",
  ],
};

describe("6b: no hard-coded interface text", () => {
  for (const [area, files] of Object.entries(AREAS)) {
    test.each(files)(`${area}: %s`, (file) => {
      expect(findHardcodedText(read(file))).toEqual([]);
    });
  }

  test("the scanner itself catches the usual shapes", () => {
    const hits = findHardcodedText([
      '<span>Saved Messages</span>',
      '<input placeholder="Search…" />',
      'const x = ok ? "Connected" : "Reconnecting...";',
      'setError("Something went wrong");',
      '<div className="btn btn-primary">{t("a.b")}</div>',
      '<img alt="Interlisan" /> <b>📞</b>',
    ].join("\n"));
    expect(hits.map((h) => h.line)).toEqual([1, 2, 3, 3, 4]);
  });
});

describe("Language names in the interface language", () => {
  const codes = [...read("client/src/lib/constants.js").matchAll(/code: "([a-z]{2})"/g)].map((m) => m[1]);

  test("every supported language has a name in both dictionaries", () => {
    expect(codes.length).toBeGreaterThanOrEqual(28);
    for (const c of codes) {
      expect([c, typeof tr[`lang.${c}`], typeof en[`lang.${c}`]]).toEqual([c, "string", "string"]);
    }
    expect([tr["lang.de"], tr["lang.en"], tr["lang.tr"]]).toEqual(["Almanca", "İngilizce", "Türkçe"]);
    expect([en["lang.de"], en["lang.en"], en["lang.tr"]]).toEqual(["German", "English", "Turkish"]);
  });

  test("the language picker and the sidebar use langName", () => {
    expect(read("client/src/components/ui/LanguageSelect.jsx")).toContain("t.langName(lang.code)");
    expect(read("client/src/components/AppLayout.jsx")).toContain("t.langName(userLang.code)");
  });
});

describe("Call log lines follow the interface language", () => {
  test("callLogText reads the callLog.* texts", () => {
    const src = read("client/src/lib/callText.js");
    for (const k of ["outgoing", "incoming", "declinedByOther", "declined", "noAnswer", "missed"]) {
      expect(src).toContain(`callLog.${k}`);
      expect(tr[`callLog.${k}`]).toMatch(/^📞 /);
      expect(en[`callLog.${k}`]).toMatch(/^📞 /);
    }
    expect(tr["callLog.missed"]).toBe("📞 Cevapsız arama");
    expect(en["callLog.missed"]).toBe("📞 Missed call");
  });
});
