import { useNavigate } from "react-router-dom";
import { Sparkles, X, Check } from "lucide-react";
import { useAuthStore } from "../store/authStore";

/** True for Plus members. Plus-only buttons show a lock otherwise and open this promo. */
export function useIsPlus() {
  return useAuthStore((s) => s.user?.subscriptionStatus === "active");
}

// What a free user sees when they tap a Plus-only feature (no API request is made).
const FEATURES = [
  "Yanıt önerileri",
  "Sohbet özeti ve görev çıkarma",
  "Belge özeti, belgeye soru ve görselden metin (OCR)",
  "Mesajı farklı tonda yeniden yazma",
  "Günde 3.000 çeviri (ücretsiz pakette 500)",
];

export default function PlusPromo({ onClose }) {
  const navigate = useNavigate();
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", backdropFilter: "blur(4px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 200 }}>
      <div role="dialog" aria-label="Interlisan Plus" onClick={(e) => e.stopPropagation()} style={{ background: "var(--surface-raised)", border: "1px solid var(--border)", borderRadius: "var(--radius-xl)", width: 400, maxWidth: "90vw", boxShadow: "var(--shadow-lg)", padding: 20 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={18} style={{ color: "var(--accent)" }} />
            <h3 style={{ fontSize: 16, fontWeight: 700 }}>Interlisan Plus</h3>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Kapat"><X size={18} /></button>
        </div>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 12 }}>Bu özellik Plus üyelere özeldir. Plus ile:</p>
        <ul style={{ listStyle: "none", padding: 0, margin: "0 0 16px", display: "flex", flexDirection: "column", gap: 8 }}>
          {FEATURES.map((f) => (
            <li key={f} style={{ display: "flex", gap: 8, fontSize: 13, color: "var(--text-primary)" }}>
              <Check size={14} style={{ color: "var(--green)", flexShrink: 0, marginTop: 2 }} />{f}
            </li>
          ))}
        </ul>
        <button className="btn btn-primary btn-block" onClick={() => { onClose(); navigate("/profile"); }}>Plus'a geç</button>
      </div>
    </div>
  );
}
