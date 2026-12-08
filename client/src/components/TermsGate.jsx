import { useState } from "react";
import api from "../api/client";
import { useAuthStore } from "../store/authStore";
import { useT, splitSlot } from "../i18n";
import Spinner from "./ui/Spinner";

/**
 * Shown instead of the app to a signed-in user who has not accepted the current
 * Terms of Use (user.termsRequired from the server): first sign-in after the terms
 * were added, or after the terms version changed. No way into the app without
 * accepting; signing out is the other choice.
 */
export default function TermsGate() {
  const t = useT();
  const { setUser, logout } = useAuthStore();
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const accept = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await api.post("/users/me/terms", { termsAccepted, ageConfirmed });
      setUser(res.data.user);
    } catch (err) {
      setError(err?.message || t("termsGate.failed"));
      setSaving(false);
    }
  };

  const [before, after] = splitSlot(t("register.termsAccept"), "link");
  const boxes = [
    ["gate-terms", termsAccepted, setTermsAccepted, (
      <>
        {before}
        <a href="/terms" target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>{t("register.termsLink")}</a>
        {after}
      </>
    )],
    ["gate-age", ageConfirmed, setAgeConfirmed, t("register.ageConfirm")],
  ];

  return (
    <div className="auth-page terms-gate">
      <div className="auth-card" role="dialog" aria-labelledby="terms-gate-title">
        <h1 id="terms-gate-title" className="auth-title">{t("termsGate.title")}</h1>
        <p className="auth-desc">{t("termsGate.text")}</p>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
          {boxes.map(([id, checked, setChecked, label]) => (
            <div key={id} style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
              <input type="checkbox" id={id} checked={checked} onChange={(e) => setChecked(e.target.checked)} style={{ marginTop: 3, cursor: "pointer" }} />
              <label htmlFor={id} style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.5, cursor: "pointer" }}>{label}</label>
            </div>
          ))}
        </div>
        {error && <div style={{ padding: "10px 14px", background: "var(--red-soft)", border: "1px solid var(--red)", borderRadius: "var(--radius-md)", color: "var(--red)", fontSize: 13, marginBottom: 12 }}>{error}</div>}
        <button type="button" className="btn btn-primary btn-block btn-lg" onClick={accept} disabled={saving || !termsAccepted || !ageConfirmed}>
          {saving ? <Spinner size="sm" /> : t("termsGate.accept")}
        </button>
        <button type="button" className="btn btn-ghost btn-block" onClick={logout} style={{ marginTop: 8 }}>
          {t("termsGate.logout")}
        </button>
      </div>
    </div>
  );
}
