/**
 * Session revocation on password reset / change.
 *
 * users.password_changed_at is stored in WHOLE seconds because a JWT's `iat`
 * has 1-second resolution: a token is revoked when it was issued in an earlier
 * second than the password change. (A token issued in the same second as the
 * change survives — that is what lets the device that changed the password get
 * a fresh token immediately.)
 */

/** Timestamp to store in users.password_changed_at (floored to the second). */
function passwordChangeTimestamp(now = Date.now()) {
  return new Date(Math.floor(now / 1000) * 1000);
}

/** True when the decoded JWT was issued before the user's last password change. */
function isTokenRevoked(decoded, user) {
  if (!user || !user.passwordChangedAt || !decoded || typeof decoded.iat !== "number") return false;
  return decoded.iat * 1000 < new Date(user.passwordChangedAt).getTime();
}

// WebSocket close code for "your session was revoked" (client signs out).
const WS_CLOSE_SESSION_REVOKED = 4002;

/**
 * Revoke every session of a user: all refresh tokens, and every open socket on
 * every instance (access tokens are rejected by isTokenRevoked).
 */
async function revokeAllSessions(userId) {
  // Lazy requires: store.js imports this module for passwordChangeTimestamp.
  const store = require("../db/store");
  const pubsub = require("./pubsub");
  await store.revokeAllUserRefreshTokens(userId);
  pubsub.publish("ws:force-logout", { userId, code: WS_CLOSE_SESSION_REVOKED, reason: "Session revoked" });
}

module.exports = { passwordChangeTimestamp, isTokenRevoked, revokeAllSessions, WS_CLOSE_SESSION_REVOKED };
