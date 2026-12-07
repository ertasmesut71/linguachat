import { useState } from "react";
import { Link, useSearchParams, useNavigate } from "react-router-dom";
import api from "../api/client";
import { useT } from "../i18n";
import AuthLangSwitch from "../components/ui/AuthLangSwitch";

export default function ResetPasswordPage() {
  const t = useT();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const tokenFromUrl = searchParams.get("token") || "";

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) { setError(t("auth.passwordMin")); return; }
    if (password !== confirm) { setError(t("auth.passwordMismatch")); return; }
    if (!tokenFromUrl) { setError(t("reset.missingToken")); return; }

    setLoading(true);
    try {
      await api.post("/auth/reset-password", { token: tokenFromUrl, newPassword: password });
      setSuccess(true);
      setTimeout(() => navigate("/login"), 3000);
    } catch (err) {
      setError(err?.message || t("reset.failed"));
    }
    setLoading(false);
  };

  return (
    <div className="auth-page">
      <AuthLangSwitch />
      <div className="auth-card">
        <div className="auth-header">
          <h1 style={{ fontSize: 24, fontWeight: 800, letterSpacing: "-0.5px" }}>
            🌐 Interlisan
          </h1>
          <p style={{ color: "var(--text-tertiary)", fontSize: 13, marginTop: 4 }}>
            {t("reset.subtitle")}
          </p>
        </div>

        {!success ? (
          <form onSubmit={handleSubmit}>
            <label className="form-label">{t("auth.newPassword")}</label>
            <input
              className="form-input"
              type="password"
              placeholder={t("auth.passwordPlaceholder")}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={8}
              autoFocus
            />
            <label className="form-label" style={{ marginTop: 10 }}>{t("auth.confirmPassword")}</label>
            <input
              className="form-input"
              type="password"
              placeholder={t("reset.confirmPlaceholder")}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
              minLength={8}
            />
            {error && <div className="form-error">{error}</div>}
            <button className="btn btn-primary" type="submit" disabled={loading} style={{ width: "100%", marginTop: 14 }}>
              {loading ? t("reset.resetting") : t("reset.submit")}
            </button>
            <div style={{ textAlign: "center", marginTop: 16, fontSize: 13 }}>
              <Link to="/login" style={{ color: "var(--accent)" }}>{t("forgot.backToLogin")}</Link>
            </div>
          </form>
        ) : (
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 36, marginBottom: 12 }}>✅</div>
            <p style={{ fontSize: 14, color: "var(--text-secondary)", lineHeight: 1.6 }}>
              {t("reset.done")}
            </p>
            <Link to="/login" className="btn btn-primary" style={{ marginTop: 16, display: "inline-block" }}>
              {t("auth.goToLogin")}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
