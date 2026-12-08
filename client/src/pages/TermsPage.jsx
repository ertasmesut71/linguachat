import { Fragment } from "react";
import { Link } from "react-router-dom";
import { useAuthStore } from "../store/authStore";
import { useT } from "../i18n";
import AuthLangSwitch from "../components/ui/AuthLangSwitch";
import { TERMS, TERMS_VERSION, COMPANY_NAME, CONTACT_EMAIL } from "../legal/termsContent";

// Public Terms of Use page (/terms), TR / EN. Text: client/src/legal/termsContent.js.
function Paragraph({ text, doc }) {
  return text.split(/(\{(?:pricing|kvkk|company|email)\})/).map((part, i) => {
    if (part === "{pricing}") return <Link key={i} to="/pricing" style={{ color: "var(--accent)" }}>{doc.links.pricing}</Link>;
    if (part === "{kvkk}") return <Link key={i} to="/kvkk" style={{ color: "var(--accent)" }}>{doc.links.kvkk}</Link>;
    if (part === "{company}") return <strong key={i}>{COMPANY_NAME}</strong>;
    if (part === "{email}") return <strong key={i}>{CONTACT_EMAIL}</strong>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

export default function TermsPage() {
  const t = useT();
  const user = useAuthStore((s) => s.user);
  const doc = TERMS[t.lang] || TERMS.tr;
  const back = (
    <Link to={user ? "/" : "/register"} style={{ color: "var(--accent)", fontSize: 13, textDecoration: "none" }}>{t("terms.back")}</Link>
  );
  return (
    // Own scroll container: html/body/#root are overflow: hidden.
    <div className="terms-page" style={{ height: "100%", overflowY: "auto", position: "relative", paddingBottom: "env(safe-area-inset-bottom, 0px)" }}>
      {!user && <AuthLangSwitch />}
      <div style={{ maxWidth: 720, margin: "0 auto", padding: "40px 24px", color: "var(--text-primary)", lineHeight: 1.7 }}>
        <div style={{ marginBottom: 24 }}>{back}</div>
        <h1 style={{ fontSize: 24, fontWeight: 700, marginBottom: 8 }}>{doc.title}</h1>
        <p style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 32 }}>
          {doc.updated} · {t("terms.version", { version: TERMS_VERSION })}
        </p>
        {doc.sections.map((s) => (
          <section key={s.h}>
            <h2 style={{ fontSize: 16, fontWeight: 600, marginTop: 28, marginBottom: 8 }}>{s.h}</h2>
            {s.p.map((text) => (
              <p key={text} style={{ fontSize: 14, color: "var(--text-secondary)", marginBottom: 8 }}><Paragraph text={text} doc={doc} /></p>
            ))}
          </section>
        ))}
        <div style={{ marginTop: 48, paddingTop: 24, borderTop: "1px solid var(--border)" }}>{back}</div>
      </div>
    </div>
  );
}
