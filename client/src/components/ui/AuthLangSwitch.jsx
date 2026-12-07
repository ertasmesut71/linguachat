import { useT, chooseUiLangSignedOut } from "../../i18n";

/**
 * TR | EN switch in the top-right corner of the signed-out pages (sign-in,
 * sign-up, forgot / reset password, QR sign-in). Kept on this device; saved
 * to the profile after sign-in unless the profile already has a language.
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
      {btn("tr", "TR")}
      <span className="auth-lang-sep" aria-hidden="true">|</span>
      {btn("en", "EN")}
    </div>
  );
}
