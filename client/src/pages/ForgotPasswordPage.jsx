import { useEffect, useState } from "react";

const RESEND_SECONDS = 60;
import { Link, useNavigate } from "react-router-dom";
import api from "../api/client";

export default function ForgotPasswordPage() {
  const navigate = useNavigate();
  const [method, setMethod] = useState("email"); // "email" | "phone"

  // Email reset (link)
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [devToken, setDevToken] = useState(null);

  // SMS reset (code + new password)
  const [phone, setPhone] = useState("");
  const [smsStep, setSmsStep] = useState("phone"); // "phone" | "code" | "done"
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [resendIn, setResendIn] = useState(0); // seconds until "Tekrar gönder" is enabled

  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (resendIn <= 0) return undefined;
    const t = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  const switchMethod = (m) => { setMethod(m); setError(null); };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api.post("/auth/request-password-reset", { email });
      setSubmitted(true);
      // Dev convenience: the server returns the token in non-production env
      if (res.dev?.token) setDevToken(res.dev.token);
    } catch (err) {
      setError(err?.message || "Something went wrong");
    }
    setLoading(false);
  };

  const handleSmsRequest = async (e) => {
    e.preventDefault();
    setError(null);
    if (phone.replace(/[^\d]/g, "").length < 7) { setError("Enter a valid phone number with country code"); return; }
    setLoading(true);
    try {
      // Same answer for every number (no enumeration); no dev code is returned.
      await api.post("/auth/password-reset/sms/request", { phone: phone.trim() });
      setSmsStep("code");
      setResendIn(RESEND_SECONDS);
    } catch (err) {
      setError(err?.message || "Could not send the code");
    }
    setLoading(false);
  };

  // Same request again; the answer is the same for every number.
  const handleSmsResend = async () => {
    if (resendIn > 0 || loading) return;
    setError(null);
    setLoading(true);
    try {
      await api.post("/auth/password-reset/sms/request", { phone: phone.trim() });
      setCode("");
      setResendIn(RESEND_SECONDS);
    } catch (err) {
      setError(err?.message || "Could not send the code");
    }
    setLoading(false);
  };

  const changeNumber = () => { setSmsStep("phone"); setCode(""); setError(null); setResendIn(0); };

  const handleSmsConfirm = async (e) => {
    e.preventDefault();
    setError(null);
    if (code.length !== 6) { setError("Enter the 6-digit code"); return; }
    if (newPassword.length < 8) { setError("Password must be at least 8 characters."); return; }
    if (newPassword !== confirmPassword) { setError("Passwords do not match."); return; }
    setLoading(true);
    try {
      await api.post("/auth/password-reset/sms/confirm", { phone: phone.trim(), code, newPassword });
      setSmsStep("done");
      setTimeout(() => navigate("/login"), 3000);
    } catch (err) {
      setError(err?.message || "Reset failed. The code may have expired.");
    }
    setLoading(false);
  };

  const tabStyle = (active) => ({
    flex: 1, padding: "8px 0", fontSize: 13, fontWeight: 600, cursor: "pointer",
    border: "none", borderBottom: `2px solid ${active ? "var(--accent)" : "transparent"}`,
    background: "transparent", color: active ? "var(--accent)" : "var(--text-tertiary)",
    fontFamily: "var(--font-sans)",
  });

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-header">
          <h1 style={{ fontSize: 24, fontWeight: 800, letterSpacing: "-0.5px" }}>
            🌐 LinguaChat
          </h1>
          <p style={{ color: "var(--text-tertiary)", fontSize: 13, marginTop: 4 }}>
            Reset your password
          </p>
        </div>

        {!submitted && smsStep === "phone" && (
          <div style={{ display: "flex", marginBottom: 16, borderBottom: "1px solid var(--border)" }}>
            <button type="button" style={tabStyle(method === "email")} onClick={() => switchMethod("email")}>Email</button>
            <button type="button" style={tabStyle(method === "phone")} onClick={() => switchMethod("phone")}>Phone (SMS)</button>
          </div>
        )}

        {method === "email" && (!submitted ? (
          <form onSubmit={handleSubmit}>
            <p style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.6, marginBottom: 16 }}>
              Enter the email address you registered with. If an account exists,
              you'll receive a password reset link.
            </p>
            <label className="form-label">Email</label>
            <input
              className="form-input"
              type="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus
            />
            {error && <div className="form-error">{error}</div>}
            <button className="btn btn-primary" type="submit" disabled={loading} style={{ width: "100%", marginTop: 14 }}>
              {loading ? "Sending…" : "Send Reset Link"}
            </button>
            <div style={{ textAlign: "center", marginTop: 16, fontSize: 13 }}>
              <Link to="/login" style={{ color: "var(--accent)" }}>Back to login</Link>
            </div>
          </form>
        ) : (
          <div>
            <div style={{ textAlign: "center", marginBottom: 16, fontSize: 36 }}>✉️</div>
            <p style={{ fontSize: 14, color: "var(--text-secondary)", lineHeight: 1.6, textAlign: "center" }}>
              If <strong>{email}</strong> is registered, a reset link has been
              sent. Check your inbox and follow the instructions.
            </p>

            {devToken && (
              <div style={{
                marginTop: 16, padding: 12, background: "var(--surface-raised)",
                border: "1px solid var(--border)", borderRadius: "var(--radius-md)",
                fontSize: 12, wordBreak: "break-all",
              }}>
                <div style={{ fontWeight: 600, marginBottom: 4, color: "var(--accent)" }}>
                  Dev mode — reset link:
                </div>
                <Link to={`/reset-password?token=${encodeURIComponent(devToken)}`} style={{ color: "var(--accent)" }}>
                  Click here to reset your password
                </Link>
              </div>
            )}

            <div style={{ textAlign: "center", marginTop: 20, fontSize: 13 }}>
              <Link to="/login" style={{ color: "var(--accent)" }}>Back to login</Link>
            </div>
          </div>
        ))}

        {method === "phone" && smsStep === "phone" && (
          <form onSubmit={handleSmsRequest}>
            <p style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.6, marginBottom: 16 }}>
              Enter the phone number on your account. If it is registered, we'll
              send you a 6-digit code by SMS.
            </p>
            <label className="form-label">Phone number</label>
            <input
              className="form-input"
              type="tel"
              placeholder="+90 555 123 4567"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
              autoFocus
            />
            {error && <div className="form-error">{error}</div>}
            <button className="btn btn-primary" type="submit" disabled={loading} style={{ width: "100%", marginTop: 14 }}>
              {loading ? "Sending…" : "Send Code"}
            </button>
            <div style={{ textAlign: "center", marginTop: 16, fontSize: 13 }}>
              <Link to="/login" style={{ color: "var(--accent)" }}>Back to login</Link>
            </div>
          </form>
        )}

        {method === "phone" && smsStep === "code" && (
          <form onSubmit={handleSmsConfirm}>
            <div style={{
              display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "6px 12px",
              padding: "10px 12px", marginBottom: 10, background: "var(--surface-raised)",
              border: "1px solid var(--border)", borderRadius: "var(--radius-md)",
            }}>
              <strong style={{ fontSize: 17, letterSpacing: "0.3px", color: "var(--text-primary)", whiteSpace: "nowrap" }}>
                {phone.trim()}
              </strong>
              <button type="button" onClick={changeNumber}
                style={{ background: "none", border: "none", color: "var(--accent)", cursor: "pointer", fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", padding: 0 }}>
                Numarayı değiştir
              </button>
            </div>
            <p style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.6, marginBottom: 16 }}>
              Numara kayıtlıysa kod birkaç saniye içinde gelir; gelmezse numarayı kontrol edin.
            </p>
            <label className="form-label">6-digit code</label>
            <input
              className="form-input"
              type="text"
              inputMode="numeric"
              maxLength={6}
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              autoFocus
            />
            <label className="form-label" style={{ marginTop: 12 }}>New password</label>
            <input className="form-input" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
            <label className="form-label" style={{ marginTop: 12 }}>Confirm new password</label>
            <input className="form-input" type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
            {error && <div className="form-error">{error}</div>}
            <button className="btn btn-primary" type="submit" disabled={loading} style={{ width: "100%", marginTop: 14 }}>
              {loading ? "Saving…" : "Set New Password"}
            </button>
            <div style={{ textAlign: "center", marginTop: 16, fontSize: 13 }}>
              <button type="button" onClick={handleSmsResend} disabled={resendIn > 0 || loading}
                style={{
                  background: "none", border: "none", fontSize: 13, fontFamily: "inherit",
                  color: resendIn > 0 ? "var(--text-tertiary)" : "var(--accent)",
                  cursor: resendIn > 0 || loading ? "default" : "pointer",
                }}>
                {resendIn > 0 ? `Tekrar gönder (${resendIn} sn)` : "Tekrar gönder"}
              </button>
            </div>
          </form>
        )}

        {method === "phone" && smsStep === "done" && (
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 36, marginBottom: 12 }}>✅</div>
            <p style={{ fontSize: 14, color: "var(--text-secondary)", lineHeight: 1.6 }}>
              Your password has been reset and all sessions were signed out.
              Redirecting to login…
            </p>
            <div style={{ marginTop: 16, fontSize: 13 }}>
              <Link to="/login" style={{ color: "var(--accent)" }}>Go to login</Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
