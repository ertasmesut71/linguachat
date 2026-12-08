import { useNavigate } from "react-router-dom";
import { Sparkles, X, Check } from "lucide-react";
import { useAuthStore } from "../store/authStore";
import { useT } from "../i18n";

/** True for Plus members. Plus-only buttons show a lock otherwise and open this promo. */
export function useIsPlus() {
  return useAuthStore((s) => s.user?.subscriptionStatus === "active");
}

// What a free user sees when they tap a Plus-only feature (no API request is made).
// Texts: plus.feature1 … plus.feature5 in the TR/EN dictionaries.
const FEATURES = ["plus.feature1", "plus.feature2", "plus.feature3", "plus.feature4", "plus.feature5"];

export default function PlusPromo({ onClose }) {
  const t = useT();
  const navigate = useNavigate();
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", backdropFilter: "blur(4px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 200 }}>
      <div role="dialog" aria-label="Interlisan Plus" onClick={(e) => e.stopPropagation()} style={{ background: "var(--surface-raised)", border: "1px solid var(--border)", borderRadius: "var(--radius-xl)", width: 400, maxWidth: "90vw", boxShadow: "var(--shadow-lg)", padding: 20 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={18} style={{ color: "var(--accent)" }} />
            <h3 style={{ fontSize: 16, fontWeight: 700 }}>Interlisan Plus</h3>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label={t("common.close")}><X size={18} /></button>
        </div>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 12 }}>{t("plus.intro")}</p>
        <ul style={{ listStyle: "none", padding: 0, margin: "0 0 16px", display: "flex", flexDirection: "column", gap: 8 }}>
          {FEATURES.map((f) => (
            <li key={f} style={{ display: "flex", gap: 8, fontSize: 13, color: "var(--text-primary)" }}>
              <Check size={14} style={{ color: "var(--green)", flexShrink: 0, marginTop: 2 }} />{t(f)}
            </li>
          ))}
        </ul>
        <button className="btn btn-primary btn-block" onClick={() => { onClose(); navigate("/pricing"); }}>{t("pricing.seePlans")}</button>
      </div>
    </div>
  );
}
