/**
 * "Saved Messages" is a direct chat named "Saved Messages" whose only member is
 * the user who created it (see chats.service findOrCreateSelfChat). Other
 * direct chats have no name.
 */
const SAVED_MESSAGES_NAME = "Saved Messages";

function isSavedMessagesChat(chat) {
  if (!chat || chat.type !== "direct" || chat.name !== SAVED_MESSAGES_NAME || !chat.createdBy) return false;
  // When members are known, the creator must be the only one.
  if (Array.isArray(chat.members)) return chat.members.length === 1 && chat.members[0].userId === chat.createdBy;
  return true;
}

module.exports = { SAVED_MESSAGES_NAME, isSavedMessagesChat };
