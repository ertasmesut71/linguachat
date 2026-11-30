/**
 * Session revocation by version.
 *
 * Every access and refresh token carries `tv` = users.token_version at signing
 * time. A password reset/change or an account deletion increments the version
 * in the same transaction as the change, so every older token is rejected at
 * once — no time window. Tokens minted before this feature carry no `tv` and
 * count as version 0 (the column's default), so a deploy signs nobody out.
 */

function versionOf(value) {
  return Number.isInteger(value) ? value : 0;
}

/** True when the token was issued for an older session version of the user. */
function isTokenRevoked(decoded, user) {
  if (!user || !decoded) return false;
  return versionOf(decoded.tv) !== versionOf(user.tokenVersion);
}

// WebSocket close code for "your session was revoked" (client signs out).
const WS_CLOSE_SESSION_REVOKED = 4002;

/**
 * Close every open socket of the user on every instance. Token invalidation
 * itself happens in the database transaction that bumps token_version.
 */
function closeUserSockets(userId) {
  const pubsub = require("./pubsub");
  pubsub.publish("ws:force-logout", { userId, code: WS_CLOSE_SESSION_REVOKED, reason: "Session revoked" });
}

module.exports = { isTokenRevoked, closeUserSockets, WS_CLOSE_SESSION_REVOKED };
