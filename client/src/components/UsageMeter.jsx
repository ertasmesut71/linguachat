import { useEffect, useState } from "react";
import api from "../api/client";
import { useT } from "../i18n";

// Profile: what is left of each allowance, today and this month (GET /api/usage/me).
// Limits come from the server (server/config/quotas.js), never from the client.
const ORDER = ["translation", "voiceSeconds", "ai", "aiDoc", "grammar"];

function Bar({ used, limit }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const color = pct >= 100 ? "var(--red)" : pct >= 80 ? "var(--yellow, #f59e0b)" : "var(--accent)";
  return (
    <div style={{ height: 6, borderRadius: 3, background: "var(--bg-tertiary)", overflow: "hidden" }}>
      <div style={{ width: `${pct}%`, height: "100%", background: color }} />
    </div>
  );
}

export default function UsageMeter() {
  const t = useT();
  const [data, setData] = useState(null);

  useEffect(() => {
    let alive = true;
    api.get("/usage/me").then((r) => { if (alive) setData(r.data?.data || r.data); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  if (!data?.metrics) return null;
  const show = (metric, n) => (metric === "voiceSeconds" ? Math.ceil(n / 60) : n);

  return (
    <div className="usage-meter" style={{ marginTop: 32, padding: 16, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "var(--radius-md)" }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: 12 }}>
        {t("usage.title")}
      </div>
      {data.paused && <div style={{ fontSize: 12, color: "var(--red)", marginBottom: 10 }}>{t("usage.paused")}</div>}
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {ORDER.filter((m) => data.metrics[m] && (data.metrics[m].day.limit || data.metrics[m].month.limit)).map((m) => {
          const { day, month } = data.metrics[m];
          return (
            <div key={m} data-metric={m}>
              <div style={{ fontSize: 13, color: "var(--text-primary)", marginBottom: 6 }}>{t(`usage.${m}`)}</div>
              {[["day", day, "usage.today"], ["month", month, "usage.thisMonth"]].filter(([, p]) => p.limit).map(([key, p, label]) => (
                <div key={key} style={{ marginBottom: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--text-secondary)", marginBottom: 3 }}>
                    <span>{t(label)}</span>
                    <span>{show(m, p.used)} / {show(m, p.limit)}</span>
                  </div>
                  <Bar used={p.used} limit={p.limit} />
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 10 }}>{t("usage.unit", { chars: data.translationUnitChars })}</div>
    </div>
  );
}
