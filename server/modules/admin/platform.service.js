const store = require("../../db/store");
const ApiError = require("../../utils/ApiError");
const Q = require("../../config/quotas");
const { closeUserSockets } = require("../../utils/sessions");
const { accountBlockCode } = require("../../utils/accountStatus");
const usage = require("../usage/usage.service");

/**
 * Platform admin panel (users.role = "admin"): user list, suspend / ban / plan,
 * API spend. Every change is written to admin_actions in the same transaction.
 * Beta rule: the admin never sees message content — only account fields and numbers.
 * Phone and e-mail leave the server masked (last 4 characters).
 */

const DURATIONS = { "1d": 24 * 60 * 60 * 1000, "7d": 7 * 24 * 60 * 60 * 1000, indefinite: null };

/** "•••1234" — only the last 4 characters (of the part before @ for e-mail). */
function maskTail(value) {
  if (!value) return null;
  const s = String(value);
  const at = s.indexOf("@");
  const local = at >= 0 ? s.slice(0, at) : s;
  return `•••${local.slice(-4)}${at >= 0 ? "@•••" : ""}`;
}

function statusOf(user) {
  if (user.deletedAt) return { state: "deleted" };
  const block = accountBlockCode(user);
  if (block === "ACCOUNT_BANNED") return { state: "banned", since: user.bannedAt, reason: user.suspensionReason || null };
  if (block === "ACCOUNT_SUSPENDED") return { state: "suspended", until: user.suspendedUntil || null, reason: user.suspensionReason || null };
  return { state: "active" };
}

/** The only user fields the panel gets (no bio, avatar, contacts or content). */
function adminView(user, usageByUser = {}) {
  return {
    id: user.id,
    displayName: user.displayName,
    email: maskTail(user.email),
    phone: maskTail(user.phoneNumber),
    role: user.role,
    plan: usage.planOf(user),
    createdAt: user.createdAt,
    lastSeenAt: user.lastSeenAt,
    status: statusOf(user),
    usage: usageByUser[user.id] || { day: {}, month: {} },
  };
}

async function listUsers({ q, page = 1, pageSize = 25 }) {
  const limit = Math.min(Math.max(pageSize, 1), 100);
  const offset = (Math.max(page, 1) - 1) * limit;
  const { users, total } = await store.adminListUsers({ q, limit, offset });
  const today = usage.turkeyDay();
  const rows = await store.adminListUsage(users.map((u) => u.id), `${today.slice(0, 8)}01`, today);
  const byUser = {};
  for (const r of rows) {
    const u = (byUser[r.userId] ||= { day: {}, month: {} });
    u.month[r.metric] = (u.month[r.metric] || 0) + r.amount;
    if (r.day === today) u.day[r.metric] = (u.day[r.metric] || 0) + r.amount;
  }
  return { users: users.map((u) => adminView(u, byUser)), total, page: Math.max(page, 1), pageSize: limit };
}

async function targetOf(adminId, userId) {
  if (userId === adminId) throw ApiError.badRequest("You cannot change your own account here").withCode("ADMIN_SELF_ACTION");
  const user = await store.findUserById(userId);
  if (!user) throw ApiError.notFound("User");
  if (user.deletedAt) throw ApiError.badRequest("This account was deleted").withCode("ADMIN_USER_DELETED");
  return user;
}

async function apply(adminId, userId, action, data, { reason = null, details = null, revokeSessions = false } = {}) {
  const user = await store.adminUpdateAccount(userId, data, { revokeSessions }, { adminId, action, reason, details });
  if (!user) throw ApiError.notFound("User");
  if (revokeSessions) closeUserSockets(userId);
  return adminView(user);
}

/** Suspend for 1 day, 7 days or indefinitely; ends every open session at once. */
async function suspend(adminId, userId, { reason, duration }) {
  await targetOf(adminId, userId);
  if (!(duration in DURATIONS)) throw ApiError.badRequest("Unknown duration");
  const now = new Date();
  const until = DURATIONS[duration] === null ? null : new Date(now.getTime() + DURATIONS[duration]);
  return apply(adminId, userId, "suspend",
    { suspendedAt: now, suspendedUntil: until, suspensionReason: reason },
    { reason, details: { duration, until: until ? until.toISOString() : null }, revokeSessions: true });
}

/** Permanent ban (until an admin lifts it); ends every open session at once. */
async function ban(adminId, userId, { reason }) {
  await targetOf(adminId, userId);
  return apply(adminId, userId, "ban",
    { bannedAt: new Date(), suspensionReason: reason },
    { reason, revokeSessions: true });
}

/** Lifts a suspension and a ban. */
async function unsuspend(adminId, userId, { reason }) {
  const user = await targetOf(adminId, userId);
  const was = statusOf(user).state;
  return apply(adminId, userId, "unsuspend",
    { suspendedAt: null, suspendedUntil: null, suspensionReason: null, bannedAt: null },
    { reason: reason || null, details: { was } });
}

/** Manual plan change: "free" or "active" (Plus). */
async function setPlan(adminId, userId, { plan, reason }) {
  const user = await targetOf(adminId, userId);
  return apply(adminId, userId, "set_plan",
    { subscriptionStatus: plan },
    { reason: reason || null, details: { from: user.subscriptionStatus || "free", to: plan } });
}

/** Today's API spend, the budget / hard limit state, and the last 7 days. */
async function spend() {
  const today = usage.turkeyDay();
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  const rows = await store.listApiSpend(days[0], today);
  const last7 = days.map((day) => {
    const r = rows.filter((x) => x.day === day);
    return { day, usd: r.reduce((s, x) => s + x.microUsd, 0) / 1e6, calls: r.reduce((s, x) => s + x.calls, 0) };
  });
  const todayRows = rows.filter((x) => x.day === today);
  const spentUsd = last7[last7.length - 1].usd;
  const { dailyBudgetUsd, hardLimitUsd } = Q.brake;
  return {
    day: today,
    today: {
      usd: spentUsd,
      calls: last7[last7.length - 1].calls,
      byProvider: todayRows.map((x) => ({ provider: x.provider, usd: x.microUsd / 1e6, calls: x.calls })),
    },
    budget: {
      dailyBudgetUsd, hardLimitUsd,
      freeStopped: spentUsd >= dailyBudgetUsd,
      allStopped: spentUsd >= hardLimitUsd,
    },
    last7,
  };
}

async function actions({ limit = 50 } = {}) {
  return store.listAdminActions({ limit: Math.min(Math.max(limit, 1), 200) });
}

module.exports = { listUsers, suspend, ban, unsuspend, setPlan, spend, actions, maskTail, DURATIONS };
