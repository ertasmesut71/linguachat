/**
 * Public view of a user record: what OTHER users are allowed to see.
 *
 * Use this for every user object sent to someone other than the user themselves
 * (user lists, search, chat members, message senders). The user's own record
 * (/auth/me, login, register, profile updates) keeps these fields.
 */
const PRIVATE_FIELDS = ["passwordHash", "email", "phoneNumber", "subscriptionStatus", "kvkkAcceptedAt", "kvkkVersion"];

function publicUser(user) {
  if (!user) return null;
  const pub = { ...user };
  for (const field of PRIVATE_FIELDS) delete pub[field];
  return pub;
}

module.exports = { publicUser, PRIVATE_FIELDS };
