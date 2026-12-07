import { useState } from "react";
import { useSearchParams, useLocation, Link } from "react-router-dom";
import api from "../api/client";
import { useAuthStore } from "../store/authStore";
import { useT, splitSlot } from "../i18n";
import AuthLangSwitch from "../components/ui/AuthLangSwitch";

/**
 * D8 — Mobile QR approval page.
 *
 * Flow:
 *  - Reads `?code=ABCDEFGH` from URL, or accepts manual code entry.
 *  - Requires the user to be logged in. A signed-out visitor (e.g. who scanned
 *    the QR with a phone that is not signed in) sees a short explanation and a
 *    sign-in button that brings them back here, code included.
 *  - On Approve: POST /api/auth/pairing/approve { code } with the user's
 *    bearer token (already attached by api/client).
 *  - Shows success: "Desktop login approved. Return to your computer."
 *  - Shows clear errors for expired / invalid / already-approved codes.
 */
export default function ScanQRPage() {
  const t = useT();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const user = useAuthStore((s) => s.user);

  const initialCode = (searchParams.get("code") || "").toUpperCase();
  const [code, setCode] = useState(initialCode);
  const [status, setStatus] = useState("ready"); // ready | submitting | success | error
  const [error, setError] = useState(null);

  const handleApprove = async (e) => {
    e?.preventDefault?.();
    const trimmed = (code || "").trim().toUpperCase();
    if (trimmed.length < 8) {
      setError(t("scan.enterCode"));
      return;
    }
    setError(null);
    setStatus("submitting");
    try {
      await api.post("/auth/pairing/approve", { code: trimmed });
      setStatus("success");
    } catch (err) {
      const msg = err?.message || t("scan.failed");
      setError(msg);
      setStatus("error");
    }
  };

  if (!user) {
    return (
      <div className="auth-page">
        <AuthLangSwitch />
        <div className="auth-card" style={{ maxWidth: 420 }}>
          <div className="auth-header" style={{ textAlign: "center" }}>
            <h1 style={{ fontSize: 24, fontWeight: 800, letterSpacing: "-0.5px" }}>
              🌐 Interlisan
            </h1>
            <p style={{ color: "var(--text-tertiary)", fontSize: 13, marginTop: 4 }}>
              {t("scan.subtitle")}
            </p>
          </div>
          <p className="scan-signed-out" style={{ fontSize: 14, color: "var(--text-secondary)", lineHeight: 1.6, textAlign: "center" }}>
            {t("scan.signedOut")}
          </p>
          <Link to="/login" state={{ from: location }} className="btn btn-primary" style={{ width: "100%", marginTop: 18, display: "block", textAlign: "center" }}>
            {t("login.signIn")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-page">
      <div className="auth-card" style={{ maxWidth: 420 }}>
        <div className="auth-header" style={{ textAlign: "center" }}>
          <h1 style={{ fontSize: 24, fontWeight: 800, letterSpacing: "-0.5px" }}>
            🌐 Interlisan
          </h1>
          <p style={{ color: "var(--text-tertiary)", fontSize: 13, marginTop: 4 }}>
            {t("scan.subtitle")}
          </p>
        </div>

        {status === "success" ? (
          <div style={{ textAlign: "center", padding: "24px 0" }}>
            <div style={{ fontSize: 48, marginBottom: 12 }}>✓</div>
            <p style={{ fontSize: 15, color: "var(--text-primary)", fontWeight: 600 }}>
              {t("scan.approved")}
            </p>
            <p style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 8, lineHeight: 1.6 }}>
              {t("scan.returnHint")}
            </p>
            <Link to="/" className="btn btn-primary" style={{ marginTop: 18, display: "inline-block" }}>
              {t("profile.backToChats")}
            </Link>
          </div>
        ) : (
          <form onSubmit={handleApprove}>
            <p style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.6, marginBottom: 14 }}>
              {splitSlot(t("scan.intro"), "action")[0]}<strong>{t("qr.approve")}</strong>{splitSlot(t("scan.intro"), "action")[1]}
            </p>

            <label className="form-label">{t("scan.codeLabel")}</label>
            <input
              className="form-input"
              type="text"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              maxLength={16}
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="ABCD1234"
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 22,
                letterSpacing: 4,
                textAlign: "center",
                fontWeight: 700,
              }}
              autoFocus
              required
            />

            {error && <div className="form-error">{error}</div>}

            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: "100%", marginTop: 14 }}
              disabled={status === "submitting"}
            >
              {status === "submitting" ? t("scan.approving") : t("qr.approve")}
            </button>

            <p style={{
              fontSize: 11, color: "var(--text-tertiary)",
              marginTop: 14, textAlign: "center", lineHeight: 1.6,
            }}>
              {t("scan.warning")}
            </p>

            <div style={{ textAlign: "center", marginTop: 16, fontSize: 13 }}>
              <Link to="/" style={{ color: "var(--accent)" }}>{t("common.cancel")}</Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
