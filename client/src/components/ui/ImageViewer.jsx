import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Download } from "lucide-react";
import { useT } from "../../i18n";

/**
 * Full-screen image viewer (message photos, avatars).
 * Closes on the X, a tap on the dark backdrop, Esc, or the phone's Back button
 * (an extra history entry is pushed while open). Tapping the image toggles
 * 2× zoom; pinch-zoom works natively. `downloadHref` adds a download button.
 */
export default function ImageViewer({ src, alt = "", fileName, downloadHref, onClose }) {
  const t = useT();
  const [zoomed, setZoomed] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Every close goes through history: X / Esc / backdrop step back, and the
  // popstate (also fired by the phone's Back button) closes the viewer.
  const close = () => {
    if (window.history.state?.imageViewer) window.history.back();
    else onCloseRef.current?.();
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!window.history.state?.imageViewer) window.history.pushState({ imageViewer: true }, "");
    const onPop = () => onCloseRef.current?.();
    const onKey = (e) => { if (e.key === "Escape") closeRef.current(); };
    window.addEventListener("popstate", onPop);
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  const btn = {
    width: 40, height: 40, borderRadius: "50%", border: "none", cursor: "pointer",
    background: "rgba(255,255,255,0.14)", color: "white",
    display: "flex", alignItems: "center", justifyContent: "center",
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt || t("viewer.image")}
      onClick={close}
      style={{
        position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.92)",
        display: "flex", alignItems: zoomed ? "flex-start" : "center", justifyContent: zoomed ? "flex-start" : "center",
        overflow: zoomed ? "auto" : "hidden",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ position: "fixed", top: "max(12px, env(safe-area-inset-top))", right: 12, display: "flex", gap: 8, zIndex: 1 }}
      >
        {downloadHref && (
          <a href={downloadHref} download={fileName || undefined} style={btn} title={t("viewer.download")} aria-label={t("viewer.download")}>
            <Download size={18} />
          </a>
        )}
        <button type="button" onClick={close} style={btn} title={t("common.close")} aria-label={t("common.close")}>
          <X size={20} />
        </button>
      </div>
      <img
        src={src}
        alt={alt}
        onClick={(e) => { e.stopPropagation(); setZoomed((z) => !z); }}
        style={zoomed
          ? { maxWidth: "none", width: "200%", cursor: "zoom-out", display: "block" }
          : { maxWidth: "100vw", maxHeight: "100dvh", objectFit: "contain", cursor: "zoom-in", display: "block" }}
      />
    </div>,
    document.body,
  );
}
