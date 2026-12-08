/**
 * Account suspension / ban (admin panel).
 *
 * - Banned (banned_at set): blocked until an admin lifts it.
 * - Suspended (suspended_at set): blocked until suspended_until; null = indefinite.
 *   A suspension whose end has passed counts as lifted (no job needed).
 *
 * A blocked account gets 401 with code ACCOUNT_BANNED / ACCOUNT_SUSPENDED on every
 * signed-in request, at sign-in, token refresh and on the socket (close 4003): the
 * client signs out and the login screen shows why. Suspending also increments
 * token_version so every open session ends at once.
 */
function accountBlockCode(user, now = new Date()) {
  if (!user) return null;
  if (user.bannedAt) return "ACCOUNT_BANNED";
  if (user.suspendedAt && (!user.suspendedUntil || new Date(user.suspendedUntil) > now)) return "ACCOUNT_SUSPENDED";
  return null;
}

const BLOCK_MESSAGES = {
  ACCOUNT_BANNED: "This account has been banned",
  ACCOUNT_SUSPENDED: "This account has been suspended",
};

/** Throws 401 ACCOUNT_BANNED / ACCOUNT_SUSPENDED when the account is blocked. */
function assertAccountActive(user) {
  const code = accountBlockCode(user);
  if (code) {
    const ApiError = require("./ApiError");
    throw ApiError.unauthorized(BLOCK_MESSAGES[code]).withCode(code);
  }
}

// Socket close code for a blocked account: the client treats it like a deleted
// account (signs out, back to login).
const WS_CLOSE_ACCOUNT_BLOCKED = 4003;

module.exports = { accountBlockCode, assertAccountActive, WS_CLOSE_ACCOUNT_BLOCKED };
