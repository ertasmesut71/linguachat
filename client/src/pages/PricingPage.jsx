import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Check, Minus } from "lucide-react";
import api from "../api/client";
import { useAuthStore } from "../store/authStore";
import { useT } from "../i18n";
import AuthLangSwitch from "../components/ui/AuthLangSwitch";
import Spinner from "../components/ui/Spinner";

// Public pricing page (/pricing, no sign-in needed).
// Prices: server/config/pricing.js; what each plan includes: server/config/quotas.js.
// Both come from GET /api/usage/plans — no plan number is written in this file.

function money(amount, currency, locale) {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol", // "$", not "US$" in en-GB
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

/** Yearly saving in whole percent against paying monthly for 12 months, or 0. */
export function yearlySavingPct(price) {
  if (!price?.month || !price?.year) return 0;
  return Math.max(0, Math.round((1 - price.year / (price.month * 12)) * 100));
}

/** Plain-language lines for one plan's limits. off: shown as not included. */
function quotaLines(q, t) {
  const n = (v) => Number(v).toLocaleString(t.locale);
  const min = (sec) => n(Math.round((sec / 60) * 10) / 10);
  const lines = [];
  const tr = q.translation;
  if (tr?.day && tr?.month) lines.push({ text: t("pricing.q.translationDayMonth", { day: n(tr.day), month: n(tr.month) }) });
  else if (tr?.month) lines.push({ text: t("pricing.q.translationMonth", { month: n(tr.month) }) });
  if (q.voiceSeconds?.month) {
    lines.push({ text: t("pricing.q.voice", { perMessage: min(q.voiceMaxSecondsPerMessage), month: min(q.voiceSeconds.month) }) });
  }
  if (q.ai?.month) {
    lines.push({ text: t("pricing.q.ai", { month: n(q.ai.month) }) });
    if (q.aiDoc?.month) lines.push({ text: t("pricing.q.aiDoc", { month: n(q.aiDoc.month) }) });
  } else {
    lines.push({ text: t("pricing.q.noAi"), off: true });
  }
  if (q.grammar?.month) lines.push({ text: t("pricing.q.grammar", { month: n(q.grammar.month) }) });
  else if (q.grammar === null && q.ai?.month) lines.push({ text: t("pricing.q.grammarInAi") });
  return lines;
}

export default function PricingPage() {
  const t = useT();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const isPlus = user?.subscriptionStatus === "active";
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [period, setPeriod] = useState("month");
  const [buying, setBuying] = useState(false);
  const [buyError, setBuyError] = useState(null);

  const load = () => {
    setFailed(false);
    api.get("/usage/plans")
      .then((r) => setData(r.data))
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  const buyPlus = async () => {
    if (!user) { navigate("/login"); return; }
    setBuying(true);
    setBuyError(null);
    try {
      const res = await api.post("/billing/create-checkout-session", { interval: period });
      const url = res?.data?.url;
      if (!url) throw new Error(t("profile.checkoutFailed"));
      window.location.href = url;
    } catch (err) {
      setBuyError(err?.message || t("profile.checkoutFailed"));
      setBuying(false);
    }
  };

  const currency = data?.pricing?.defaultCurrency || "USD";
  const plans = data?.pricing?.plans || [];
  const saving = Math.max(0, ...plans.map((p) => yearlySavingPct(p.prices?.[currency])));

  return (
    // Own scroll container: html/body/#root are overflow: hidden.
    <div className="pricing-page" style={{ height: "100%", overflowY: "auto", position: "relative", paddingBottom: "env(safe-area-inset-bottom, 0px)" }}>
      {!user && <AuthLangSwitch />}
      <div style={{ maxWidth: 1040, margin: "0 auto", padding: "40px 16px 48px", color: "var(--text-primary)" }}>
        <Link to={user ? "/" : "/login"} style={{ color: "var(--accent)", fontSize: 13, textDecoration: "none" }}>{t("pricing.back")}</Link>
        <h1 style={{ fontSize: 26, fontWeight: 700, margin: "16px 0 6px", textAlign: "center" }}>{t("pricing.title")}</h1>
        <p style={{ fontSize: 14, color: "var(--text-secondary)", textAlign: "center", margin: "0 0 20px" }}>{t("pricing.subtitle")}</p>

        <div role="group" aria-label={t("pricing.period")} style={{ display: "flex", justifyContent: "center", marginBottom: 24 }}>
          <div style={{ display: "inline-flex", gap: 4, padding: 4, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 999 }}>
            {[["month", t("pricing.monthly")], ["year", t("pricing.yearly")]].map(([key, label]) => (
              <button
                key={key}
                type="button"
                data-period={key}
                aria-pressed={period === key}
                onClick={() => setPeriod(key)}
                style={{
                  border: "none", cursor: "pointer", borderRadius: 999, padding: "8px 16px", fontSize: 13, fontWeight: 600,
                  background: period === key ? "var(--accent)" : "transparent",
                  color: period === key ? "var(--text-inverse)" : "var(--text-secondary)",
                }}
              >
                {label}
                {key === "year" && saving > 0 && (
                  <span className="pricing-saving" style={{ marginLeft: 6, fontSize: 11, fontWeight: 700, color: period === key ? "var(--text-inverse)" : "var(--green)" }}>
                    {t("pricing.save", { pct: saving })}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        {!data && !failed && <div style={{ display: "flex", justifyContent: "center", padding: 40 }}><Spinner size="lg" /></div>}
        {failed && (
          <div style={{ textAlign: "center", padding: 24 }}>
            <p style={{ color: "var(--text-secondary)", marginBottom: 12 }}>{t("pricing.loadFailed")}</p>
            <button type="button" className="btn btn-primary" onClick={load}>{t("common.tryAgain")}</button>
          </div>
        )}

        {data && (
          <div className="pricing-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 16, alignItems: "stretch" }}>
            {plans.map((p) => {
              const price = p.prices?.[currency] || {};
              const yearly = period === "year" && price.year !== undefined;
              const amount = yearly ? price.year : price.month;
              const highlight = p.id === "plus";
              const q = p.quota ? data.plans?.[p.quota] : null;
              const unit = p.perUser ? t("pricing.perUserMonth") : yearly ? t("pricing.perYear") : t("pricing.perMonth");
              return (
                <div
                  key={p.id}
                  data-plan={p.id}
                  className="pricing-card"
                  style={{
                    display: "flex", flexDirection: "column", padding: 20, borderRadius: "var(--radius-lg)",
                    background: highlight ? "var(--surface-raised)" : "var(--surface)",
                    border: `1px solid ${highlight ? "var(--accent)" : "var(--border)"}`,
                    boxShadow: highlight ? "0 0 0 3px var(--accent-soft)" : "none",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
                    <h2 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>{t(`pricing.plan.${p.id}`)}</h2>
                    {p.comingSoon && (
                      <span className="pricing-soon" style={{ fontSize: 11, fontWeight: 700, padding: "3px 8px", borderRadius: 999, background: "var(--accent-soft)", color: "var(--accent)" }}>
                        {t("pricing.comingSoon")}
                      </span>
                    )}
                  </div>
                  <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 14px", minHeight: 36 }}>{t(`pricing.desc.${p.id}`)}</p>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
                    <span className="pricing-amount" style={{ fontSize: 30, fontWeight: 800 }}>{money(amount, currency, t.locale)}</span>
                    {amount > 0 && <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>{unit}</span>}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--green)", minHeight: 18, margin: "4px 0 14px" }}>
                    {yearly && price.year > 0 && t("pricing.yearlyEquivalent", { price: money(Math.round((price.year / 12) * 100) / 100, currency, t.locale) })}
                    {yearly && price.year > 0 && yearlySavingPct(price) > 0 && ` · ${t("pricing.save", { pct: yearlySavingPct(price) })}`}
                  </div>

                  {q && (
                    <ul style={{ listStyle: "none", padding: 0, margin: "0 0 18px", display: "flex", flexDirection: "column", gap: 8, flex: 1 }}>
                      {quotaLines(q, t).map((l) => (
                        <li key={l.text} style={{ display: "flex", gap: 8, fontSize: 13, color: l.off ? "var(--text-tertiary)" : "var(--text-primary)" }}>
                          {l.off
                            ? <Minus size={14} style={{ flexShrink: 0, marginTop: 3 }} />
                            : <Check size={14} style={{ color: "var(--green)", flexShrink: 0, marginTop: 3 }} />}
                          <span>{l.text}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {!q && <div style={{ flex: 1 }} />}

                  {p.id === "free" && (
                    user
                      ? (!isPlus && <button type="button" className="btn btn-secondary btn-block" disabled>{t("pricing.currentPlan")}</button>)
                      : <Link to="/register" className="btn btn-secondary btn-block" style={{ textDecoration: "none", textAlign: "center" }}>{t("pricing.startFree")}</Link>
                  )}
                  {p.id === "plus" && (
                    isPlus
                      ? <button type="button" className="btn btn-secondary btn-block" disabled>{t("pricing.currentPlan")}</button>
                      : p.checkout?.[period]
                        ? <button type="button" className="btn btn-primary btn-block" onClick={buyPlus} disabled={buying}>{buying ? <Spinner size="sm" /> : t("plus.upgrade")}</button>
                        : <button type="button" className="btn btn-secondary btn-block pricing-buy-soon" disabled>{t("pricing.comingSoon")}</button>
                  )}
                  {p.id === "plus" && buyError && <div style={{ marginTop: 8, fontSize: 12, color: "var(--red)" }}>{buyError}</div>}
                </div>
              );
            })}
          </div>
        )}

        {data && (
          <p style={{ fontSize: 12, color: "var(--text-tertiary)", textAlign: "center", marginTop: 24 }}>
            {t("usage.unit", { chars: data.translationUnitChars })}
          </p>
        )}
      </div>
    </div>
  );
}
