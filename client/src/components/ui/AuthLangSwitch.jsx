import { useT, chooseUiLangSignedOut } from "../../i18n";

/**
 * TR | EN switch in the top-right corner of the signed-out pages (sign-in,
 * sign-up, forgot / reset password, QR sign-in). Kept on this device; a change
 * made here wins over the profile language after sign-in and is saved to it.
 */
export default function AuthLangSwitch() {
  const t = useT();
  const btn = (lang, label) => (
    <button
      type="button"
      lang={lang}
      aria-pressed={t.lang === lang}
      className={`auth-lang-btn${t.lang === lang ? " active" : ""}`}
      onClick={() => chooseUiLangSignedOut(lang)}
    >
      {label}
    </button>
  );
  return (
    <div className="auth-lang-switch" role="group" aria-label={t("profile.uiLang")}>
      <span className="auth-lang-icon" aria-hidden="true">🌐</span>
      {btn("tr", "TR")}
      {btn("en", "EN")}
    </div>
  );
}
