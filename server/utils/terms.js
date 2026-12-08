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

module.exports = { TERMS_VERSION, termsRequired, withTermsStatus };
