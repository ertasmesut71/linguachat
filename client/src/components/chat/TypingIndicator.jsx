import { useT } from "../../i18n";

export default function TypingIndicator({ names }) {
  const t = useT();
  if (!names || names.length === 0) return null;

  const text =
    names.length === 1
      ? t("typing.one", { name: names[0] })
      : names.length === 2
      ? t("typing.two", { name: names[0], other: names[1] })
      : t("typing.many", { name: names[0], count: names.length - 1 });

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "6px 16px",
        fontSize: 12,
        color: "var(--text-tertiary)",
        fontStyle: "italic",
      }}
    >
      <span
        style={{
          display: "inline-flex",
          gap: 3,
        }}
      >
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            style={{
              width: 5,
              height: 5,
              borderRadius: "50%",
              background: "var(--text-tertiary)",
              animation: `typingBounce 1.4s infinite ease-in-out`,
              animationDelay: `${i * 0.2}s`,
            }}
          />
        ))}
      </span>
      {text}

      <style>{`
        @keyframes typingBounce {
          0%, 80%, 100% { transform: translateY(0); }
          40% { transform: translateY(-5px); }
        }
      `}</style>
    </div>
  );
}
