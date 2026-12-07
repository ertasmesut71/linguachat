import { useEffect, useRef, useState, useCallback } from "react";
import { Link, useNavigate } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import api, { setAccessToken } from "../api/client";
import { useAuthStore } from "../store/authStore";
import { useT, splitSlot } from "../i18n";
import AuthLangSwitch from "../components/ui/AuthLangSwitch";

// One status check at a time: the next one is scheduled after the answer.
const POLL_INTERVAL_MS = 3000;
// After 429 / server / network error: wait longer before the next check (last repeats).
const BACKOFF_MS = [10000, 20000, 30000];

/**
 * D8 — Desktop QR login page.
 *
 * Flow:
 *  1. On mount, POST /api/auth/pairing/create with this device's user-agent
 *     as deviceLabel. Server returns { code, nonce, expiresAt }.
 *  2. Render a QR encoding `{origin}/scan?code={code}` so a logged-in mobile
 *     can hit the approval page in one tap.
 *  3. Also display the 8-character code in plain text below the QR so the
 *     user can manually type it on the mobile if their camera fails.
 *  4. Poll POST /api/auth/pairing/poll every 3 seconds with { code, nonce };
 *     on 429 / 5xx / network error wait 10, 20, then 30 s (no burst of requests).
 *  5. On { status: "approved" }, save tokens, set user in the auth store,
 *     and navigate to "/".
 *  6. On expiry/error, surface a refresh prompt.
 *
 * Cleanup: clears the poll interval on unmount.
 */
export default function QRLoginPage() {
  const t = useT();
  const navigate = useNavigate();
  const [pairing, setPairing] = useState(null);     // { code, nonce, expiresAt }
  const [error, setError] = useState(null);
  const [status, setStatus] = useState("loading"); // loading | waiting | approved | expired | error
  const [slowDown, setSlowDown] = useState(false);  // true while waiting after a 429
  const pollRef = useRef(null);
  const cancelledRef = useRef(false);

  // Build the QR payload — a URL the mobile can open in one tap.
  const qrUrl = pairing
    ? `${window.location.origin}/scan?code=${encodeURIComponent(pairing.code)}`
    : "";

  // ─── Create pairing request on mount ───
  useEffect(() => {
    cancelledRef.current = false;
    let mounted = true;

    const startPairing = async () => {
      try {
        const res = await api.post("/auth/pairing/create", {
          deviceLabel: navigator.userAgent.slice(0, 120),
        });
        if (!mounted) return;
        setPairing(res.data);
        setStatus("waiting");
      } catch (err) {
        if (!mounted) return;
        setError(err?.message || t("qr.startFailed"));
        setStatus("error");
      }
    };
    startPairing();

    return () => {
      mounted = false;
      cancelledRef.current = true;
      if (pollRef.current) {
        clearTimeout(pollRef.current);
        pollRef.current = null;
      }
    };
  }, []);

  // ─── Polling ───
  useEffect(() => {
    if (!pairing || status !== "waiting") return;
    let failures = 0;
    const schedule = (ms) => { pollRef.current = setTimeout(poll, ms); };

    async function poll() {
      pollRef.current = null;
      if (cancelledRef.current) return;
      // The code is past its expiry: no need to ask the server.
      if (pairing.expiresAt && Date.now() >= new Date(pairing.expiresAt).getTime()) {
        setStatus("expired");
        return;
      }
      try {
        const res = await api.post("/auth/pairing/poll", {
          code: pairing.code,
          nonce: pairing.nonce,
        }, { silent: true });
        if (cancelledRef.current) return;
        failures = 0;
        setSlowDown(false);

        if (res.data?.status === "approved") {
          setStatus("approved");
          // Persist tokens & user — same shape as a normal login
          setAccessToken(res.data.accessToken);
          useAuthStore.setState({ user: res.data.user, error: null });
          // Brief pause so the user sees the success state, then go home
          setTimeout(() => { navigate("/", { replace: true }); }, 600);
          return;
        }
        // status === "pending" → check again a little later
        schedule(POLL_INTERVAL_MS);
      } catch (err) {
        if (cancelledRef.current) return;
        // Temporary (too many requests, server or network error): wait, then go on.
        if (err?.status === 429 || err?.status === 0 || err?.status >= 500) {
          setSlowDown(err.status === 429);
          schedule(BACKOFF_MS[Math.min(failures++, BACKOFF_MS.length - 1)]);
          return;
        }
        // Terminal errors (expired, consumed, wrong nonce, etc.): stop. Match the server's own (English) message; err.message may be translated.
        const msg = err?.message || t("qr.sessionError");
        if (/expired|completed|consumed/i.test(err?.serverMessage || msg)) {
          setStatus("expired");
        } else {
          setError(msg);
          setStatus("error");
        }
      }
    };

    // First check after one interval (the code was just created).
    schedule(POLL_INTERVAL_MS);

    return () => {
      if (pollRef.current) { clearTimeout(pollRef.current); pollRef.current = null; }
    };
  }, [pairing, status, navigate]);

  const handleRefresh = useCallback(() => {
    // Trigger a full re-mount by reloading. Simpler than redoing all state.
    window.location.reload();
  }, []);

  const [step3Before, step3After] = splitSlot(t("qr.step3"), "action");

  return (
    <div className="auth-page">
      <AuthLangSwitch />
      <div className="auth-card" style={{ maxWidth: 420 }}>
        <div className="auth-header" style={{ textAlign: "center" }}>
          <h1 style={{ fontSize: 24, fontWeight: 800, letterSpacing: "-0.5px" }}>
            🌐 Interlisan
          </h1>
          <p style={{ color: "var(--text-tertiary)", fontSize: 13, marginTop: 4 }}>
            {t("qr.subtitle")}
          </p>
        </div>

        {status === "loading" && (
          <div style={{ textAlign: "center", padding: "32px 0" }}>
            <div className="spinner spinner-md" style={{ margin: "0 auto" }} />
            <p style={{ marginTop: 12, fontSize: 13, color: "var(--text-secondary)" }}>
              {t("qr.generating")}
            </p>
          </div>
        )}

        {(status === "waiting" || status === "approved") && pairing && (
          <>
            <div style={{
              background: "white",
              borderRadius: "var(--radius-lg)",
              padding: 16,
              margin: "12px auto",
              width: "fit-content",
            }}>
              <QRCodeSVG value={qrUrl} size={224} level="M" includeMargin={false} />
            </div>

            <div style={{ textAlign: "center", marginTop: 8 }}>
              <div style={{ fontSize: 12, color: "var(--text-tertiary)", marginBottom: 4 }}>
                {t("qr.manual")}
              </div>
              <div style={{
                fontFamily: "var(--font-mono)",
                fontSize: 24,
                fontWeight: 700,
                letterSpacing: 4,
                color: "var(--accent)",
                background: "var(--surface-raised)",
                border: "1px solid var(--border)",
                padding: "8px 16px",
                borderRadius: "var(--radius-md)",
                display: "inline-block",
              }}>
                {pairing.code}
              </div>
            </div>

            <ol style={{
              fontSize: 12, color: "var(--text-secondary)",
              marginTop: 18, paddingLeft: 22, lineHeight: 1.7,
            }}>
              <li>{t("qr.step1")}</li>
              <li>{t("qr.step2")}</li>
              <li>{step3Before}<strong>{t("qr.approve")}</strong>{step3After}</li>
            </ol>

            {slowDown && status === "waiting" && (
              <p className="qr-slow-down" style={{ fontSize: 12, color: "var(--text-tertiary)", textAlign: "center", marginTop: 8 }}>
                {t("qr.slowDown")}
              </p>
            )}

            {status === "approved" && (
              <div style={{
                marginTop: 12, padding: 12, textAlign: "center",
                background: "var(--green-soft)", color: "var(--green)",
                borderRadius: "var(--radius-md)", fontSize: 13, fontWeight: 600,
              }}>
                {t("qr.approved")}
              </div>
            )}
          </>
        )}

        {status === "expired" && (
          <div style={{ textAlign: "center", padding: "24px 0" }}>
            <div style={{ fontSize: 36, marginBottom: 8 }}>⌛</div>
            <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>
              {t("qr.expired")}
            </p>
            <button
              onClick={handleRefresh}
              className="btn btn-primary"
              style={{ marginTop: 12 }}
            >
              {t("qr.newCode")}
            </button>
          </div>
        )}

        {status === "error" && (
          <div style={{ textAlign: "center", padding: "24px 0" }}>
            <div style={{
              padding: 12, marginBottom: 12,
              background: "var(--red-soft)", border: "1px solid var(--red)",
              borderRadius: "var(--radius-md)", color: "var(--red)", fontSize: 13,
            }}>
              {error || t("common.error")}
            </div>
            <button onClick={handleRefresh} className="btn btn-primary">
              {t("common.tryAgain")}
            </button>
          </div>
        )}

        <div style={{ textAlign: "center", marginTop: 18, fontSize: 13 }}>
          <Link to="/login" style={{ color: "var(--accent)" }}>← {t("forgot.backToLogin")}</Link>
        </div>
      </div>
    </div>
  );
}
