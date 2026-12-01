/**
 * Content-Disposition with a readable file name in every browser:
 * an ASCII fallback in filename="..." plus the exact UTF-8 name in filename*
 * (RFC 6266 / RFC 5987). With no stored name, one is made from the MIME type.
 */
const EXT_BY_MIME = {
  "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp",
  "image/heic": "heic", "image/heif": "heif", "image/svg+xml": "svg",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
  "audio/mpeg": "mp3", "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a",
  "application/pdf": "pdf", "text/plain": "txt", "text/csv": "csv", "application/json": "json",
};

function fallbackName(contentType) {
  const type = String(contentType || "").split(";")[0].trim().toLowerCase();
  const ext = EXT_BY_MIME[type];
  const base = type.startsWith("image/") ? "image" : type.startsWith("video/") ? "video" : type.startsWith("audio/") ? "audio" : "file";
  return ext ? `${base}.${ext}` : base;
}

function asciiFallback(name) {
  const ascii = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")   // ş → s, ü → u
    .replace(/ı/g, "i").replace(/İ/g, "I")
    .replace(/[^\x20-\x7E]/g, "_")
    .replace(/["\\]/g, "_")
    .trim();
  return ascii || "file";
}

function encodeRfc5987(value) {
  return encodeURIComponent(value).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

function contentDisposition(type, originalName, contentType) {
  const name = String(originalName || "").replace(/[\r\n]/g, " ").trim() || fallbackName(contentType);
  return `${type}; filename="${asciiFallback(name)}"; filename*=UTF-8''${encodeRfc5987(name)}`;
}

module.exports = { contentDisposition, fallbackName };
