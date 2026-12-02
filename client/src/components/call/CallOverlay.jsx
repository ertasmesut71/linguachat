import { useEffect, useState } from "react";
import { Phone, PhoneOff } from "lucide-react";
import Avatar from "../ui/Avatar";
import { useCallStore } from "../../store/callStore";

/**
 * Call UI on top of every screen: incoming call (Kabul et / Reddet), outgoing
 * call (Aranıyor… / İptal), the in-call bar (timer + Kapat) above the live
 * subtitles, and a short note when a call ends.
 */
const fmt = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

const ENDED_TEXT = {
  hangup: (d) => `Arama sona erdi · ${fmt(d || 0)}`,
  disconnected: (d) => `Bağlantı koptu · ${fmt(d || 0)}`,
  declined: () => "Arama reddedildi",
  cancelled: () => "Arama iptal edildi",
  no_answer: () => "Yanıt yok",
  busy: () => "Meşgul",
};

const roundBtn = (bg) => ({
  width: 64, height: 64, borderRadius: "50%", border: "none", cursor: "pointer",
  background: bg, color: "white", display: "flex", alignItems: "center", justifyContent: "center",
  boxShadow: "0 6px 20px rgba(0,0,0,0.35)",
});

function Elapsed({ since }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return <span>{fmt(Math.max(0, Math.floor((now - since) / 1000)))}</span>;
}

export default function CallOverlay() {
  const { call, ended, init, accept, decline, hangup, dismissEnded } = useCallStore();
  useEffect(() => { init(); }, [init]);

  if (call && (call.status === "incoming" || call.status === "outgoing")) {
    const incoming = call.status === "incoming";
    const peer = call.peer || { id: call.chatId, displayName: "…" };
    return (
      <div role="dialog" aria-modal="true" aria-label={incoming ? "Gelen arama" : "Aranıyor"} style={{
        position: "fixed", inset: 0, zIndex: 1100, background: "rgba(10,10,15,0.94)", backdropFilter: "blur(10px)",
        display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, padding: 24, color: "white",
      }}>
        <div style={{ animation: "pulse 2s infinite" }}><Avatar user={peer} size={96} /></div>
        <div style={{ fontSize: 22, fontWeight: 700, textAlign: "center" }}>{peer.displayName}</div>
        <div style={{ fontSize: 14, color: "rgba(255,255,255,0.6)" }}>{incoming ? "Gelen sesli arama · çevirili" : "Aranıyor…"}</div>
        <div style={{ display: "flex", gap: 48, marginTop: 36 }}>
          {incoming ? (
            <>
              <div style={{ textAlign: "center" }}>
                <button type="button" onClick={decline} style={roundBtn("var(--red, #e5484d)")} aria-label="Reddet"><PhoneOff size={26} /></button>
                <div style={{ marginTop: 8, fontSize: 13 }}>Reddet</div>
              </div>
              <div style={{ textAlign: "center" }}>
                <button type="button" onClick={accept} style={roundBtn("var(--green, #30a46c)")} aria-label="Kabul et"><Phone size={26} /></button>
                <div style={{ marginTop: 8, fontSize: 13 }}>Kabul et</div>
              </div>
            </>
          ) : (
            <div style={{ textAlign: "center" }}>
              <button type="button" onClick={hangup} style={roundBtn("var(--red, #e5484d)")} aria-label="İptal"><PhoneOff size={26} /></button>
              <div style={{ marginTop: 8, fontSize: 13 }}>İptal</div>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (call && call.status === "active") {
    return (
      <div role="status" style={{
        position: "fixed", top: "max(10px, env(safe-area-inset-top))", left: "50%", transform: "translateX(-50%)", zIndex: 1100,
        display: "flex", alignItems: "center", gap: 12, padding: "8px 10px 8px 16px", borderRadius: 999,
        background: "rgba(20,20,28,0.95)", border: "1px solid rgba(255,255,255,0.12)", color: "white", fontSize: 14,
        boxShadow: "0 6px 24px rgba(0,0,0,0.4)",
      }}>
        <span style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--green, #30a46c)" }} />
        <span style={{ fontWeight: 600, maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{call.peer?.displayName || "Arama"}</span>
        <span style={{ fontVariantNumeric: "tabular-nums", color: "rgba(255,255,255,0.7)" }}><Elapsed since={call.answeredAt} /></span>
        <button type="button" onClick={hangup} aria-label="Aramayı kapat" style={{
          border: "none", borderRadius: 999, padding: "6px 12px", cursor: "pointer", color: "white",
          background: "var(--red, #e5484d)", display: "flex", alignItems: "center", gap: 6, fontWeight: 600,
        }}><PhoneOff size={14} /> Kapat</button>
      </div>
    );
  }

  if (ended) {
    // The callee of an unanswered call (timed out / caller hung up / dropped while ringing) missed it.
    const missedByMe = ended.role === "callee" && ended.status === "missed";
    const text = ended.message || (missedByMe ? "Cevapsız arama"
      : ENDED_TEXT[ended.reason] ? ENDED_TEXT[ended.reason](ended.duration) : "Arama sona erdi");
    return (
      <div role="status" onClick={dismissEnded} style={{
        position: "fixed", top: "max(10px, env(safe-area-inset-top))", left: "50%", transform: "translateX(-50%)", zIndex: 1100,
        padding: "10px 16px", borderRadius: 999, background: "rgba(20,20,28,0.95)", color: "white", fontSize: 14,
        border: "1px solid rgba(255,255,255,0.12)", cursor: "pointer",
      }}>
        📞 {ended.peer?.displayName ? `${ended.peer.displayName} · ` : ""}{text}
      </div>
    );
  }

  return null;
}
