import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../api/client";
import { useAuthStore } from "../store/authStore";
import { useT } from "../i18n";
import Spinner from "../components/ui/Spinner";

// Platform admin panel (/admin, users.role = "admin"; the server answers 403 to
// everyone else). Account fields and numbers only — never message content.
// Phone and e-mail arrive already masked from the server.

const box = { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "var(--radius-md)", padding: 16 };
const th = { textAlign: "left", padding: "8px 10px", fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.5px", whiteSpace: "nowrap", borderBottom: "1px solid var(--border)" };
const td = { padding: "8px 10px", fontSize: 13, borderBottom: "1px solid var(--border)", verticalAlign: "top" };
const input = { width: "100%", padding: "8px 10px", fontSize: 14, borderRadius: "var(--radius-sm)", border: "1px solid var(--border)", background: "var(--bg)", color: "var(--text-primary)" };

function fmtDate(iso, locale, withTime = true) {
  if (!iso) return "";
  const d = new Date(iso);
  return withTime
    ? d.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })
    : d.toLocaleDateString(locale, { dateStyle: "medium" });
}
const usd = (n, locale) => new Intl.NumberFormat(locale, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n || 0);

function UsageCell({ u, t }) {
  const n = (v) => Number(v || 0).toLocaleString(t.locale);
  return (
    <span style={{ whiteSpace: "nowrap" }}>
      {t("admin.usage.translation", { n: n(u.translation) })}
      <br />
      <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>
        {t("admin.usage.aiVoice", { ai: n(u.ai), min: n(Math.round((u.voiceSeconds || 0) / 60)) })}
      </span>
    </span>
  );
}

function StatusBadge({ status, t }) {
  const colors = { active: "var(--green)", suspended: "var(--amber, #d97706)", banned: "var(--red)", deleted: "var(--text-tertiary)" };
  return (
    <span data-state={status.state} style={{ color: colors[status.state], fontWeight: 600, fontSize: 12 }}>
      {t(`admin.state.${status.state}`)}
      {status.state === "suspended" && (
        <span style={{ display: "block", fontWeight: 400, color: "var(--text-secondary)" }}>
          {status.until ? t("admin.until", { date: fmtDate(status.until, t.locale) }) : t("admin.indefinite")}
        </span>
      )}
      {status.reason && <span style={{ display: "block", fontWeight: 400, color: "var(--text-secondary)" }}>{status.reason}</span>}
    </span>
  );
}

function ActionPanel({ target, selfId, onDone, onClose, t }) {
  const [reason, setReason] = useState("");
  const [duration, setDuration] = useState("1d");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const self = target.id === selfId;
  const blocked = target.status.state === "suspended" || target.status.state === "banned";
  const deleted = target.status.state === "deleted";

  const run = async (action, body, confirmKey) => {
    if (confirmKey && !window.confirm(t(confirmKey, { name: target.displayName }))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.post(`/admin/users/${target.id}/${action}`, body);
      onDone(res.data.user);
    } catch (err) {
      setError(err?.message || t("admin.actionFailed"));
    }
    setBusy(false);
  };
  const reasonOk = reason.trim().length >= 3;

  return (
    <div className="admin-action-panel" style={{ ...box, marginTop: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 12 }}>
        <strong style={{ fontSize: 15 }}>{target.displayName}</strong>
        <button type="button" className="btn btn-secondary" onClick={onClose}>{t("admin.close")}</button>
      </div>
      {self && <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>{t("admin.selfNote")}</p>}
      {deleted && <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>{t("admin.deletedNote")}</p>}
      {!self && !deleted && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <label style={{ fontSize: 13 }}>
            {t("admin.reason")}
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} placeholder={t("admin.reasonPlaceholder")} style={{ ...input, marginTop: 4, resize: "vertical" }} />
          </label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <select value={duration} onChange={(e) => setDuration(e.target.value)} aria-label={t("admin.duration")} style={{ ...input, width: "auto" }}>
              <option value="1d">{t("admin.duration.1d")}</option>
              <option value="7d">{t("admin.duration.7d")}</option>
              <option value="indefinite">{t("admin.duration.indefinite")}</option>
            </select>
            <button type="button" className="btn btn-primary" data-action="suspend" disabled={busy || !reasonOk} onClick={() => run("suspend", { reason: reason.trim(), duration }, "admin.confirmSuspend")}>{t("admin.suspend")}</button>
            <button type="button" className="btn btn-danger" data-action="ban" disabled={busy || !reasonOk} onClick={() => run("ban", { reason: reason.trim() }, "admin.confirmBan")} style={{ background: "var(--red)", color: "#fff", border: "none" }}>{t("admin.ban")}</button>
            {blocked && (
              <button type="button" className="btn btn-secondary" data-action="unsuspend" disabled={busy} onClick={() => run("unsuspend", reason.trim() ? { reason: reason.trim() } : {})}>{t("admin.unsuspend")}</button>
            )}
          </div>
          {!reasonOk && <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("admin.reasonHint")}</div>}
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", borderTop: "1px solid var(--border)", paddingTop: 12 }}>
            <span style={{ fontSize: 13 }}>{t("admin.plan")}: <strong>{t(`admin.planName.${target.plan}`)}</strong></span>
            <button type="button" className="btn btn-secondary" data-action="plan" disabled={busy} onClick={() => run("plan", { plan: target.plan === "plus" ? "free" : "active", ...(reason.trim() ? { reason: reason.trim() } : {}) })}>
              {target.plan === "plus" ? t("admin.makeFree") : t("admin.makePlus")}
            </button>
          </div>
          {busy && <Spinner size="sm" />}
          {error && <div style={{ fontSize: 13, color: "var(--red)" }}>{error}</div>}
        </div>
      )}
    </div>
  );
}

function UsersTab({ t, selfId }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState(null);

  const load = useCallback(() => {
    setFailed(false);
    const params = new URLSearchParams({ page: String(page) });
    if (query) params.set("q", query);
    api.get(`/admin/users?${params}`).then((r) => setData(r.data)).catch(() => setFailed(true));
  }, [page, query]);
  useEffect(load, [load]);

  const onDone = (user) => {
    setData((d) => d && { ...d, users: d.users.map((u) => (u.id === user.id ? { ...u, ...user, usage: u.usage } : u)) });
    setSelected((s) => (s && s.id === user.id ? { ...s, ...user, usage: s.usage } : s));
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div>
      <form onSubmit={(e) => { e.preventDefault(); setPage(1); setQuery(q.trim()); }} style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("admin.searchPlaceholder")} aria-label={t("admin.search")} style={input} />
        <button type="submit" className="btn btn-primary">{t("admin.search")}</button>
      </form>
      {!data && !failed && <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Spinner size="lg" /></div>}
      {failed && (
        <div style={{ textAlign: "center", padding: 24 }}>
          <p style={{ color: "var(--text-secondary)" }}>{t("admin.loadFailed")}</p>
          <button type="button" className="btn btn-primary" onClick={load}>{t("common.tryAgain")}</button>
        </div>
      )}
      {data && (
        <>
          <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>{t("admin.total", { n: data.total })}</div>
          <div className="admin-table-wrap" style={{ overflowX: "auto", border: "1px solid var(--border)", borderRadius: "var(--radius-md)", background: "var(--surface)" }}>
            <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 860 }}>
              <thead>
                <tr>
                  <th style={th}>{t("admin.col.name")}</th>
                  <th style={th}>{t("admin.col.signup")}</th>
                  <th style={th}>{t("admin.col.lastSeen")}</th>
                  <th style={th}>{t("admin.col.plan")}</th>
                  <th style={th}>{t("admin.col.today")}</th>
                  <th style={th}>{t("admin.col.month")}</th>
                  <th style={th}>{t("admin.col.status")}</th>
                  <th style={th} />
                </tr>
              </thead>
              <tbody>
                {data.users.map((u) => (
                  <tr key={u.id} data-user={u.id} style={{ background: selected?.id === u.id ? "var(--accent-soft)" : "transparent" }}>
                    <td style={td}>
                      <strong>{u.displayName}</strong>
                      {u.role !== "user" && <span style={{ marginLeft: 6, fontSize: 11, color: "var(--accent)" }}>{t(`admin.role.${u.role}`)}</span>}
                      <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{[u.email, u.phone].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td style={td}>{fmtDate(u.createdAt, t.locale, false)}</td>
                    <td style={td}>{fmtDate(u.lastSeenAt, t.locale)}</td>
                    <td style={td}>{t(`admin.planName.${u.plan}`)}</td>
                    <td style={td}><UsageCell u={u.usage.day} t={t} /></td>
                    <td style={td}><UsageCell u={u.usage.month} t={t} /></td>
                    <td style={td}><StatusBadge status={u.status} t={t} /></td>
                    <td style={td}><button type="button" className="btn btn-secondary" onClick={() => setSelected(u)}>{t("admin.manage")}</button></td>
                  </tr>
                ))}
                {data.users.length === 0 && <tr><td style={{ ...td, textAlign: "center", color: "var(--text-secondary)" }} colSpan={8}>{t("admin.noUsers")}</td></tr>}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 12, marginTop: 12, fontSize: 13 }}>
              <button type="button" className="btn btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("admin.prev")}</button>
              <span>{t("admin.pageOf", { page, pages })}</span>
              <button type="button" className="btn btn-secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t("admin.next")}</button>
            </div>
          )}
          {selected && <ActionPanel key={selected.id} target={selected} selfId={selfId} onDone={onDone} onClose={() => setSelected(null)} t={t} />}
        </>
      )}
    </div>
  );
}

function SpendTab({ t }) {
  const [s, setS] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = () => { setFailed(false); api.get("/admin/spend").then((r) => setS(r.data)).catch(() => setFailed(true)); };
  useEffect(load, []);
  if (failed) return <div style={{ textAlign: "center", padding: 24 }}><p style={{ color: "var(--text-secondary)" }}>{t("admin.loadFailed")}</p><button type="button" className="btn btn-primary" onClick={load}>{t("common.tryAgain")}</button></div>;
  if (!s) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Spinner size="lg" /></div>;
  const max = Math.max(s.budget.hardLimitUsd, ...s.last7.map((d) => d.usd), 0.0001);
  const state = s.budget.allStopped ? "allStopped" : s.budget.freeStopped ? "freeStopped" : "ok";
  const stateColor = { ok: "var(--green)", freeStopped: "var(--amber, #d97706)", allStopped: "var(--red)" }[state];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="admin-spend-today" style={box}>
        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("admin.spend.today", { date: fmtDate(`${s.day}T12:00:00Z`, t.locale, false) })}</div>
        <div style={{ fontSize: 30, fontWeight: 800, margin: "4px 0" }}>{usd(s.today.usd, t.locale)}</div>
        <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
          {t("admin.spend.limits", { budget: usd(s.budget.dailyBudgetUsd, t.locale), hard: usd(s.budget.hardLimitUsd, t.locale) })}
          {" · "}{t("admin.spend.calls", { n: s.today.calls })}
        </div>
        <div data-brake={state} style={{ marginTop: 8, fontSize: 13, fontWeight: 600, color: stateColor }}>{t(`admin.spend.state.${state}`)}</div>
        {s.today.byProvider.length > 0 && (
          <ul style={{ listStyle: "none", padding: 0, margin: "10px 0 0", fontSize: 13 }}>
            {s.today.byProvider.map((p) => <li key={p.provider}>{p.provider}: {usd(p.usd, t.locale)} ({t("admin.spend.calls", { n: p.calls })})</li>)}
          </ul>
        )}
      </div>
      <div style={box}>
        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10 }}>{t("admin.spend.last7")}</div>
        {s.last7.map((d) => (
          <div key={d.day} data-day={d.day} style={{ display: "grid", gridTemplateColumns: "110px 1fr 90px", gap: 8, alignItems: "center", fontSize: 13, marginBottom: 6 }}>
            <span>{fmtDate(`${d.day}T12:00:00Z`, t.locale, false)}</span>
            <div style={{ height: 10, background: "var(--bg)", borderRadius: 5, position: "relative", overflow: "hidden" }}>
              <div style={{ width: `${Math.min(100, (d.usd / max) * 100)}%`, height: "100%", background: d.usd >= s.budget.dailyBudgetUsd ? "var(--red)" : "var(--accent)" }} />
            </div>
            <span style={{ textAlign: "right" }}>{usd(d.usd, t.locale)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ActionsTab({ t }) {
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = () => { setFailed(false); api.get("/admin/actions").then((r) => setRows(r.data.actions)).catch(() => setFailed(true)); };
  useEffect(load, []);
  if (failed) return <div style={{ textAlign: "center", padding: 24 }}><p style={{ color: "var(--text-secondary)" }}>{t("admin.loadFailed")}</p><button type="button" className="btn btn-primary" onClick={load}>{t("common.tryAgain")}</button></div>;
  if (!rows) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Spinner size="lg" /></div>;
  if (rows.length === 0) return <p style={{ color: "var(--text-secondary)", textAlign: "center" }}>{t("admin.log.empty")}</p>;
  return (
    <div style={{ overflowX: "auto", border: "1px solid var(--border)", borderRadius: "var(--radius-md)", background: "var(--surface)" }}>
      <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 640 }}>
        <thead>
          <tr>
            <th style={th}>{t("admin.log.when")}</th>
            <th style={th}>{t("admin.log.action")}</th>
            <th style={th}>{t("admin.log.target")}</th>
            <th style={th}>{t("admin.log.admin")}</th>
            <th style={th}>{t("admin.reason")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id}>
              <td style={td}>{fmtDate(a.createdAt, t.locale)}</td>
              <td style={td}>
                {t(`admin.log.type.${a.action}`)}
                {a.details?.duration && <span style={{ color: "var(--text-secondary)" }}> ({t(`admin.duration.${a.details.duration}`)})</span>}
                {a.details?.to && <span style={{ color: "var(--text-secondary)" }}> ({t(`admin.planName.${a.details.to === "active" ? "plus" : "free"}`)})</span>}
              </td>
              <td style={{ ...td, fontFamily: "monospace", fontSize: 12 }}>{String(a.targetUserId || "").slice(0, 8)}</td>
              <td style={{ ...td, fontFamily: "monospace", fontSize: 12 }}>{String(a.adminId).slice(0, 8)}</td>
              <td style={td}>{a.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AdminPage() {
  const t = useT();
  const user = useAuthStore((s) => s.user);
  const [tab, setTab] = useState("users");
  const tabs = [["users", t("admin.tab.users")], ["spend", t("admin.tab.spend")], ["log", t("admin.tab.log")]];

  return (
    // Own scroll container: html/body/#root are overflow: hidden.
    <div className="admin-page" style={{ height: "100%", overflowY: "auto", paddingBottom: "env(safe-area-inset-bottom, 0px)" }}>
      <div style={{ maxWidth: 1200, margin: "0 auto", padding: "24px 16px 48px", color: "var(--text-primary)" }}>
        <Link to="/" style={{ color: "var(--accent)", fontSize: 13, textDecoration: "none" }}>{t("pricing.back")}</Link>
        <h1 style={{ fontSize: 24, fontWeight: 700, margin: "12px 0 4px" }}>{t("admin.title")}</h1>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 16px" }}>{t("admin.subtitle")}</p>
        <div role="tablist" style={{ display: "flex", gap: 4, marginBottom: 16, borderBottom: "1px solid var(--border)" }}>
          {tabs.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              data-tab={key}
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              style={{
                border: "none", background: "transparent", cursor: "pointer", padding: "10px 14px", fontSize: 14, fontWeight: 600,
                color: tab === key ? "var(--accent)" : "var(--text-secondary)",
                borderBottom: `2px solid ${tab === key ? "var(--accent)" : "transparent"}`,
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === "users" && <UsersTab t={t} selfId={user?.id} />}
        {tab === "spend" && <SpendTab t={t} />}
        {tab === "log" && <ActionsTab t={t} />}
      </div>
    </div>
  );
}
