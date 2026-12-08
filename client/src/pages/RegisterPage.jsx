import { useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { useAuthStore } from "../store/authStore";
import { useForm } from "../hooks/useForm";
import LanguageSelect from "../components/ui/LanguageSelect";
import Spinner from "../components/ui/Spinner";
import api, { setAccessToken } from "../api/client";
import { useT, splitSlot } from "../i18n";
import AuthLangSwitch from "../components/ui/AuthLangSwitch";

export default function RegisterPage() {
  const t = useT();
  const navigate = useNavigate();
  const { register, error: authError, clearError } = useAuthStore();
  const [mode, setMode] = useState("sms"); // "email" | "phone" | "sms"
  const [kvkkAccepted, setKvkkAccepted] = useState(false);
  // Terms of Use + 18+: both mandatory next to the KVKK box.
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const allConsents = kvkkAccepted && termsAccepted && ageConfirmed;

  // ─── SMS passwordless state ───
  const [smsStep, setSmsStep] = useState("phone"); // "phone" | "code" | "profile"
  const [smsPhone, setSmsPhone] = useState("");
  const [smsCode, setSmsCode] = useState("");
  const [smsDevCode, setSmsDevCode] = useState(null);
  const [smsName, setSmsName] = useState("");
  const [smsLang, setSmsLang] = useState("en");
  const [smsLoading, setSmsLoading] = useState(false);
  const [smsError, setSmsError] = useState(null);

  // ─── Password form (email + phone modes) ───
  const {
    values, errors, isSubmitting, submitError,
    handleChange, handleBlur, handleSubmit, setValue,
  } = useForm({
    initialValues: {
      displayName: "", email: "", phoneNumber: "",
      password: "", confirmPassword: "", primaryLang: "en",
    },
    validate: (vals) => {
      const errs = {};
      if (!vals.displayName.trim()) errs.displayName = t("register.displayNameRequired");
      else if (vals.displayName.trim().length > 100) errs.displayName = t("register.displayNameTooLong");
      if (mode === "email") {
        if (!vals.email.trim()) errs.email = t("register.emailRequired");
        else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(vals.email)) errs.email = t("register.emailInvalid");
      } else {
        if (!vals.phoneNumber.trim()) errs.phoneNumber = t("login.phoneRequired");
        else if (vals.phoneNumber.replace(/[^\d]/g, "").length < 7) errs.phoneNumber = t("register.phoneTooShort");
        else if (vals.phoneNumber.replace(/[^\d]/g, "").length > 15) errs.phoneNumber = t("register.phoneTooLong");
      }
      if (!vals.password) errs.password = t("login.passwordRequired");
      else if (vals.password.length < 8) errs.password = t("auth.passwordMin");
      if (vals.password && vals.confirmPassword !== vals.password) errs.confirmPassword = t("auth.passwordMismatch");
      return errs;
    },
    onSubmit: async (vals) => {
      clearError();
      await register({
        email: mode === "email" ? vals.email : undefined,
        phoneNumber: mode === "phone" ? vals.phoneNumber : undefined,
        password: vals.password,
        displayName: vals.displayName.trim(),
        primaryLang: vals.primaryLang,
        kvkkAccepted,
        termsAccepted,
        ageConfirmed,
      });
      navigate("/", { replace: true });
    },
  });

  // ─── SMS: request OTP ───
  const handleSmsRequest = async () => {
    const digits = smsPhone.replace(/[^\d]/g, "");
    if (digits.length < 7) { setSmsError(t("auth.invalidPhone")); return; }
    setSmsLoading(true); setSmsError(null); setSmsDevCode(null);
    try {
      const res = await api.post("/auth/otp/request", { phone: smsPhone.trim(), purpose: "signup" });
      if (res.data?.dev?.code) setSmsDevCode(res.data.dev.code);
      setSmsStep("code");
    } catch (err) {
      setSmsError(err?.message || t("login.sendFailed"));
    }
    setSmsLoading(false);
  };

  // ─── SMS: verify OTP + create account ───
  const handleSmsVerify = async () => {
    if (smsCode.length !== 6) { setSmsError(t("login.enterCode")); return; }
    if (!smsName.trim()) { setSmsError(t("register.displayNameRequired")); return; }
    setSmsLoading(true); setSmsError(null);
    try {
      const res = await api.post("/auth/otp/verify", {
        phone: smsPhone.trim(), code: smsCode, purpose: "signup",
        displayName: smsName.trim(), primaryLang: smsLang, kvkkAccepted, termsAccepted, ageConfirmed,
      });
      if (res.data?.accessToken) {
        setAccessToken(res.data.accessToken);
        useAuthStore.setState({ user: res.data.user, error: null });
        navigate("/", { replace: true });
      } else {
        setSmsError(t("register.noToken"));
      }
    } catch (err) {
      setSmsError(err?.message || t("login.verifyFailed"));
    }
    setSmsLoading(false);
  };

  const displayError = mode === "sms" ? smsError : (submitError || authError);

  const modeBtn = (key, label) => (
    <button type="button" onClick={() => { setMode(key); clearError(); setSmsError(null); }} style={{
      flex: 1, padding: "7px 0", borderRadius: "var(--radius-md)",
      border: `1.5px solid ${mode === key ? "var(--accent)" : "var(--border)"}`,
      background: mode === key ? "var(--accent-soft)" : "transparent",
      color: mode === key ? "var(--accent)" : "var(--text-secondary)",
      fontSize: 11, fontWeight: 600, cursor: "pointer", fontFamily: "var(--font-sans)",
    }}>
      {label}
    </button>
  );

  const [kvkkBefore, kvkkAfter] = splitSlot(t("register.kvkkAccept"), "link");
  const kvkkLabel = (
    <>
      {kvkkBefore}
      <a href="/kvkk" target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>{t("register.kvkkLink")}</a>
      {kvkkAfter}
    </>
  );
  const [termsBefore, termsAfter] = splitSlot(t("register.termsAccept"), "link");

  // KVKK, Terms of Use and 18+ boxes (same for the SMS and password forms).
  const consentBoxes = (suffix) => (
    <div className="register-consents" style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
      {[
        [`kvkk-${suffix}`, kvkkAccepted, setKvkkAccepted, kvkkLabel],
        [`terms-${suffix}`, termsAccepted, setTermsAccepted, (
          <>
            {termsBefore}
            <a href="/terms" target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>{t("register.termsLink")}</a>
            {termsAfter}
          </>
        )],
        [`age-${suffix}`, ageConfirmed, setAgeConfirmed, t("register.ageConfirm")],
      ].map(([id, checked, setChecked, label]) => (
        <div key={id} style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
          <input type="checkbox" id={id} checked={checked} onChange={e => setChecked(e.target.checked)} style={{ marginTop: 3, cursor: "pointer" }} />
          <label htmlFor={id} style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5, cursor: "pointer" }}>
            {label}
          </label>
        </div>
      ))}
    </div>
  );

  return (
    <div className="auth-page">
      <div className="auth-orb auth-orb-1" />
      <div className="auth-orb auth-orb-2" />
      <AuthLangSwitch />
      <div className="auth-card">
        <img className="auth-logo-img" src="/icons/brand-logo-light.png" alt="Interlisan" width="224" height="56" />
        <h1 className="auth-title">{t("register.title")}</h1>
        <p className="auth-desc">{t("register.subtitle")}</p>

        {displayError && (
          <div style={{
            padding: "10px 14px", background: "var(--red-soft)",
            border: "1px solid var(--red)", borderRadius: "var(--radius-md)",
            color: "var(--red)", fontSize: 13, marginBottom: 20,
          }}>{displayError}</div>
        )}

        {/* Mode toggle */}
        <div style={{ display: "flex", gap: 4, marginBottom: 14 }}>
          {modeBtn("sms", t("register.modeSms"))}
          {modeBtn("email", t("register.modeEmail"))}
          {modeBtn("phone", t("register.modePhone"))}
        </div>

        {/* ═══ SMS PASSWORDLESS ═══ */}
        {mode === "sms" && smsStep === "phone" && (
          <div>
            <div className="form-group">
              <label className="form-label" htmlFor="smsPhone">{t("login.phone")}</label>
              <input id="smsPhone" type="tel" className="form-input"
                placeholder="+90 555 123 4567" value={smsPhone}
                onChange={(e) => setSmsPhone(e.target.value)}
                autoComplete="tel" autoFocus />
              <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 4 }}>
                {t("register.smsHint")}
              </div>
            </div>
            <button onClick={handleSmsRequest} disabled={smsLoading}
              className="btn btn-primary btn-block btn-lg" style={{ marginTop: 8 }}>
              {smsLoading ? <><Spinner size="sm" /> {t("login.sendingCode")}</> : t("login.sendCode")}
            </button>
          </div>
        )}

        {mode === "sms" && smsStep === "code" && (
          <div>
            <div style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 12, lineHeight: 1.5 }}>
              {t("login.codeSentTo")} <strong>{smsPhone}</strong>
            </div>

            {smsDevCode && (
              <div style={{
                padding: "8px 12px", background: "var(--accent-soft)",
                border: "1px solid var(--accent)", borderRadius: "var(--radius-md)",
                fontSize: 12, color: "var(--accent)", marginBottom: 12, textAlign: "center",
              }}>
                {t("login.testCode")} <strong style={{ fontSize: 16, letterSpacing: 2 }}>{smsDevCode}</strong>
              </div>
            )}

            <div className="form-group">
              <input type="text" className="form-input" placeholder="000000"
                value={smsCode} maxLength={6} autoComplete="one-time-code" inputMode="numeric" autoFocus
                onChange={(e) => setSmsCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                style={{ textAlign: "center", fontSize: 24, letterSpacing: 8, fontWeight: 700 }} />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="smsName">{t("register.displayName")}</label>
              <input id="smsName" type="text" className="form-input" placeholder={t("register.displayNamePlaceholder")}
                value={smsName} onChange={(e) => setSmsName(e.target.value)} autoComplete="name" />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="smsLang">{t("register.primaryLang")}</label>
              <LanguageSelect value={smsLang} onChange={(e) => setSmsLang(e.target.value)} name="smsLang" />
              <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 4 }}>
                {t("register.primaryLangHintSms")}
              </div>
            </div>

            {consentBoxes("sms")}
            <button onClick={handleSmsVerify}
              disabled={smsLoading || smsCode.length !== 6 || !smsName.trim() || !allConsents}
              className="btn btn-primary btn-block btn-lg" style={{ marginTop: 8 }}>
              {smsLoading ? <><Spinner size="sm" /> {t("register.creatingAccount")}</> : t("register.verifyCreate")}
            </button>

            <div style={{ display: "flex", justifyContent: "space-between", marginTop: 12 }}>
              <button onClick={() => { setSmsStep("phone"); setSmsCode(""); setSmsDevCode(null); setSmsError(null); }}
                style={{ background: "none", border: "none", color: "var(--text-tertiary)", cursor: "pointer", fontFamily: "var(--font-sans)", fontSize: 12 }}>
                {t("login.changeNumber")}
              </button>
              <button onClick={() => { setSmsCode(""); setSmsDevCode(null); handleSmsRequest(); }} disabled={smsLoading}
                style={{ background: "none", border: "none", color: "var(--accent)", cursor: "pointer", fontFamily: "var(--font-sans)", fontSize: 12 }}>
                {t("login.resendCode")}
              </button>
            </div>
          </div>
        )}

        {/* ═══ EMAIL / PHONE+PASSWORD ═══ */}
        {(mode === "email" || mode === "phone") && (
          <form onSubmit={handleSubmit}>
            <div className="form-group">
              <label className="form-label" htmlFor="displayName">{t("register.displayName")}</label>
              <input id="displayName" name="displayName" type="text" className="form-input"
                placeholder={t("register.displayNamePlaceholder")} value={values.displayName}
                onChange={handleChange} onBlur={handleBlur} autoComplete="name" autoFocus />
              {errors.displayName && <div className="form-error">{errors.displayName}</div>}
            </div>

            {mode === "email" ? (
              <div className="form-group">
                <label className="form-label" htmlFor="email">{t("register.email")}</label>
                <input id="email" name="email" type="email" className="form-input"
                  placeholder={t("register.emailPlaceholder")} value={values.email}
                  onChange={handleChange} onBlur={handleBlur} autoComplete="email" />
                {errors.email && <div className="form-error">{errors.email}</div>}
              </div>
            ) : (
              <div className="form-group">
                <label className="form-label" htmlFor="phoneNumber">{t("login.phone")}</label>
                <input id="phoneNumber" name="phoneNumber" type="tel" className="form-input"
                  placeholder="+90 555 123 4567" value={values.phoneNumber}
                  onChange={handleChange} onBlur={handleBlur} autoComplete="tel" />
                {errors.phoneNumber && <div className="form-error">{errors.phoneNumber}</div>}
              </div>
            )}

            <div className="form-group">
              <label className="form-label" htmlFor="password">{t("login.password")}</label>
              <input id="password" name="password" type="password" className="form-input"
                placeholder={t("auth.passwordPlaceholder")} value={values.password}
                onChange={handleChange} onBlur={handleBlur} autoComplete="new-password" />
              {errors.password && <div className="form-error">{errors.password}</div>}
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="confirmPassword">{t("auth.confirmPassword")}</label>
              <input id="confirmPassword" name="confirmPassword" type="password" className="form-input"
                placeholder={t("auth.confirmPlaceholder")} value={values.confirmPassword}
                onChange={handleChange} onBlur={handleBlur} autoComplete="new-password" />
              {errors.confirmPassword && <div className="form-error">{errors.confirmPassword}</div>}
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="primaryLang">{t("register.primaryLang")}</label>
              <LanguageSelect value={values.primaryLang} onChange={(e) => setValue("primaryLang", e.target.value)} name="primaryLang" />
              <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 4 }}>
                {t("register.primaryLangHint")}
              </div>
            </div>

            {consentBoxes("pw")}
            <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={isSubmitting || !allConsents} style={{ marginTop: 8 }}>
              {isSubmitting ? <><Spinner size="sm" /> {t("register.creatingAccount")}</> : t("register.createAccount")}
            </button>
          </form>
        )}

        <div className="auth-footer">
          {t("register.haveAccount")} <Link to="/login">{t("register.signIn")}</Link>
        </div>
      </div>
    </div>
  );
}
