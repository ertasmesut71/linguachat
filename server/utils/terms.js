/**
 * Version of the Terms of Use users accept (with the 18+ confirmation).
 * Stored in users.terms_version. Bump it together with the client text
 * (client/src/legal/termsContent.js) whenever the terms change: every user whose
 * stored version differs is asked again on their next sign-in.
 */
const TERMS_VERSION = "2026-12";

/** True when this user has not accepted the current terms yet. */
function termsRequired(user) {
  return !!user && user.termsVersion !== TERMS_VERSION;
}

/** The user's own record with `termsRequired` added (never sent for other users). */
function withTermsStatus(user) {
  return user ? { ...user, termsRequired: termsRequired(user) } : user;
}

/**
 * Signed-in requests a user who has not accepted the current terms may still make:
 * accept them, read their own record, sign out, delete the account. Everything
 * else gets 403 TERMS_REQUIRED. (Token refresh, /api/usage/plans and the /terms,
 * /kvkk, /pricing pages need no sign-in, so they are never blocked.)
 */
const TERMS_EXEMPT = new Set([
  "POST /api/users/me/terms",
  "GET /api/auth/me",
  "POST /api/auth/logout",
  "POST /api/users/me/delete/otp",
  "POST /api/users/me/delete",
]);

function isTermsExempt(method, url, body) {
  const path = String(url || "").split("?")[0].replace(/\/+$/, "");
  const key = `${String(method).toUpperCase()} ${path}`;
  if (TERMS_EXEMPT.has(key)) return true;
  // The acceptance screen saves the chosen interface language: a profile update
  // whose body is exactly { uiLang } passes; any other profile field does not.
  if (key === "PATCH /api/users/me/profile") {
    return !!body && typeof body === "object" && !Array.isArray(body)
      && Object.keys(body).length === 1 && Object.keys(body)[0] === "uiLang";
  }
  return false;
}

// Socket close code when the current terms are not accepted (not a sign-out).
const WS_CLOSE_TERMS_REQUIRED = 4005;

module.exports = { TERMS_VERSION, termsRequired, withTermsStatus, isTermsExempt, TERMS_EXEMPT, WS_CLOSE_TERMS_REQUIRED };
