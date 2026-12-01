const store = require("../db/store");
const ApiError = require("./ApiError");

/**
 * Who may read an uploaded file (media_files / media_file_messages):
 *  - avatar files: any signed-in user
 *  - not yet sent (no linked message): only the uploader
 *  - sent: members of the chat of a linked message that is not deleted for
 *    everyone and not expired. Once every linked message is deleted, nobody.
 * kind "media" = /api/media/<id> (thumbnails "_thumb" / posters "_poster" share
 * the base id); kind "audio" = /api/voice/audio/<id>.
 */
const DERIVED_SUFFIX = /_(thumb|poster)$/;

function baseFileId(fileId, kind) {
  const id = String(fileId || "");
  return kind === "media" ? id.replace(DERIVED_SUFFIX, "") : id;
}

function isGone(link, now) {
  if (link.deletedAt) return true;
  return !!link.expiresAt && new Date(link.expiresAt).getTime() <= now;
}

async function assertCanReadFile(fileId, userId, kind = "media") {
  const id = baseFileId(fileId, kind);
  const file = id ? await store.findMediaFile(id) : null;
  if (!file || file.kind !== kind) throw ApiError.notFound("File");
  if (file.purpose === "avatar") return file;

  const links = await store.listMediaFileLinks(id);
  if (links.length === 0) {
    if (file.uploadedBy && file.uploadedBy === userId) return file;
    throw ApiError.forbidden("No access to this file");
  }
  const now = Date.now();
  const live = links.filter((l) => !isGone(l, now));
  if (live.length === 0) throw ApiError.notFound("File"); // deleted for everyone
  for (const l of live) {
    if (await store.findChatMember(l.chatId, userId)) return file;
  }
  throw ApiError.forbidden("No access to this file");
}

/**
 * A message may carry a file only if the sender uploaded it and it has not
 * been sent before (so a deleted message's file cannot be revived).
 */
async function assertCanAttachFile(fileId, userId, kind = "media") {
  const id = String(fileId || "");
  const file = id ? await store.findMediaFile(id) : null;
  if (!file || file.kind !== kind || file.purpose !== "message" || file.uploadedBy !== userId) {
    throw ApiError.forbidden("File not found or not uploaded by you");
  }
  const links = await store.listMediaFileLinks(id);
  if (links.length > 0) throw ApiError.forbidden("This file was already sent; upload it again");
  return file;
}

module.exports = { assertCanReadFile, assertCanAttachFile, baseFileId };
