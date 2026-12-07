/**
 * Short text for a photo/video/file message (push body, previews). Their content
 * is only the file name — e.g. a camera's "1796146196531521343707.jpg" — so it is
 * never shown as-is. Returns null for any other message type.
 */
const { pushText } = require("./pushText");

const MAX_NAME = 30;

function shortName(name) {
  const s = String(name || "").trim();
  return s.length > MAX_NAME ? `${s.slice(0, MAX_NAME - 1)}…` : s;
}

function mediaPreviewText(type, fileName, lang = "tr") {
  if (type === "image") return pushText(lang, "photo");
  if (type === "video") return pushText(lang, "video");
  if (type === "file") {
    const name = shortName(fileName);
    return name ? pushText(lang, "fileNamed", { name }) : pushText(lang, "file");
  }
  return null;
}

module.exports = { mediaPreviewText };
