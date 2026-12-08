const store = require("../../db/store");
const Q = require("../../config/quotas");
const ApiError = require("../../utils/ApiError");

/**
 * Usage quotas (config/quotas.js) and the emergency brake on daily API spend.
 *
 * - check(user, feature): may this user start a paid action now? Remaining > 0 is
 *   enough (a group message with hak > 0 is translated into every language).
 * - charge(userId, feature, amount): count what was actually sent to a paid API.
 *   Returns a warning when the usage crosses 80% of a limit.
 * - recordSpend(provider, usd): add an API call's cost to today's total (brake).
 *
 * Days and months start at 00:00 Turkey time. If the usage tables cannot be read
 * the action is allowed (logged): a database hiccup must not stop messaging.
 */

const FEATURES = ["translation", "voiceSeconds", "ai", "aiDoc", "grammar"];

function turkeyDay(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: Q.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
const monthStartOf = (day) => `${day.slice(0, 8)}01`;

function planOf(user) {
  return user?.subscriptionStatus === "active" ? "plus" : "free";
}

/** The counter a feature uses on a plan: grammar counts as ai on Plus. */
function metricFor(plan, feature) {
  return feature === "grammar" && !Q.plans[plan].grammar ? "ai" : feature;
}

const translationUnits = (text) => Math.max(1, Math.ceil(String(text || "").length / Q.translationUnitChars));

class QuotaError extends ApiError {
  constructor(code, metric, message) {
    super(429, message);
    this.code = code; // "QUOTA_EXCEEDED" | "DAILY_BUDGET_REACHED"
    this.metric = metric;
  }
}

// ─── Emergency brake ───

const BRAKE_CACHE_MS = 15_000;
let brakeCache = { day: null, micro: 0, at: 0 };
const warned = new Set(); // `${day}|budget` / `${day}|hard`, so the 80% warning is logged once a day

async function spentTodayUsd() {
  const day = turkeyDay();
  if (brakeCache.day !== day || Date.now() - brakeCache.at > BRAKE_CACHE_MS) {
    try {
      brakeCache = { day, micro: await store.getApiSpendMicroUsd(day), at: Date.now() };
    } catch (err) {
      console.warn(`[budget] could not read today's spend (${err?.name || "Error"})`);
      brakeCache = { day, micro: brakeCache.day === day ? brakeCache.micro : 0, at: Date.now() };
    }
  }
  return brakeCache.micro / 1e6;
}

async function brakeState() {
  const spent = await spentTodayUsd();
  return {
    spentUsd: spent,
    freeStopped: spent >= Q.brake.dailyBudgetUsd,
    allStopped: spent >= Q.brake.hardLimitUsd,
  };
}

function warnBudget(spent) {
  const day = turkeyDay();
  for (const [name, limit] of [["budget", Q.brake.dailyBudgetUsd], ["hard", Q.brake.hardLimitUsd]]) {
    const key = `${day}|${name}`;
    if (warned.has(key) || spent < limit * Q.brake.warnAt) continue;
    warned.add(key);
    const what = name === "budget" ? "API_DAILY_BUDGET_USD (free users stop at 100%)" : "API_DAILY_HARD_LIMIT_USD (everyone stops at 100%)";
    console.warn(`[budget] API spend today $${spent.toFixed(4)} reached ${Math.round((spent / limit) * 100)}% of ${what} $${limit}`);
  }
}

/** Add the cost of one API call to today's total. Never throws. */
async function recordSpend(provider, usd) {
  if (!(usd > 0)) return;
  const day = turkeyDay();
  try {
    await store.addApiSpend(day, provider, usd * 1e6);
  } catch (err) {
    console.warn(`[budget] could not record spend (${err?.name || "Error"})`);
  }
  if (brakeCache.day === day) brakeCache.micro += usd * 1e6;
  warnBudget(await spentTodayUsd());
}

// ─── Quotas ───

async function usageOf(userId) {
  const today = turkeyDay();
  const rows = await store.listUsage(userId, monthStartOf(today), today);
  const day = {}, month = {};
  for (const r of rows) {
    month[r.metric] = (month[r.metric] || 0) + r.amount;
    if (r.day === today) day[r.metric] = (day[r.metric] || 0) + r.amount;
  }
  return { day, month };
}

/** { day: {used, limit}, month: {used, limit} } for one metric on a plan. */
function metricStatus(plan, metric, usage) {
  const limits = Q.plans[plan][metric] || { day: null, month: null };
  return {
    day: { used: usage.day[metric] || 0, limit: limits.day },
    month: { used: usage.month[metric] || 0, limit: limits.month },
  };
}

function remainingOf(status) {
  let left = Infinity;
  for (const p of ["day", "month"]) {
    if (status[p].limit !== null && status[p].limit !== undefined) left = Math.min(left, status[p].limit - status[p].used);
  }
  return left;
}

async function resolveUser(userOrId) {
  return typeof userOrId === "string" ? store.findUserById(userOrId) : userOrId;
}

/**
 * May this user start a paid action of `feature` now?
 * @returns {{ ok: true } | { ok: false, code, metric }}
 */
async function check(userOrId, feature) {
  const user = await resolveUser(userOrId);
  if (!user) return { ok: true }; // no such user: nothing to count against (callers check membership)
  const plan = planOf(user);
  const brake = await brakeState();
  if (brake.allStopped || (plan === "free" && brake.freeStopped)) {
    return { ok: false, code: "DAILY_BUDGET_REACHED", metric: metricFor(plan, feature) };
  }
  let usage;
  try {
    usage = await usageOf(user.id);
  } catch (err) {
    console.warn(`[quota] could not read usage (${err?.name || "Error"}); allowing`);
    return { ok: true };
  }
  const metrics = feature === "aiDoc" ? ["ai", "aiDoc"] : [metricFor(plan, feature)];
  for (const metric of metrics) {
    if (remainingOf(metricStatus(plan, metric, usage)) <= 0) return { ok: false, code: "QUOTA_EXCEEDED", metric };
  }
  return { ok: true };
}

const QUOTA_MESSAGES = {
  QUOTA_EXCEEDED: "Your usage limit for this feature has been reached.",
  DAILY_BUDGET_REACHED: "This feature is paused for today. Please try again tomorrow.",
};

/** check(), throwing a 429 QuotaError when not allowed. */
async function assertAvailable(userOrId, feature) {
  const r = await check(userOrId, feature);
  if (!r.ok) throw new QuotaError(r.code, r.metric, QUOTA_MESSAGES[r.code]);
}

/**
 * Count `amount` of `feature` for the user (aiDoc also counts as ai).
 * @returns {Promise<null | { metric, period, used, limit }>} a warning when 80% is crossed
 */
async function charge(userOrId, feature, amount = 1) {
  if (!(amount > 0)) return null;
  const user = await resolveUser(userOrId);
  if (!user) return null;
  const plan = planOf(user);
  const metrics = feature === "aiDoc" ? ["ai", "aiDoc"] : [metricFor(plan, feature)];
  const day = turkeyDay();
  try {
    for (const metric of metrics) await store.addUsage(user.id, day, metric, amount);
    const usage = await usageOf(user.id);
    for (const metric of metrics) {
      const s = metricStatus(plan, metric, usage);
      for (const period of ["day", "month"]) {
        const { used, limit } = s[period];
        if (!limit) continue;
        const mark = limit * Q.warnAt;
        if (used >= mark && used - amount < mark) return { metric, period, used, limit };
      }
    }
  } catch (err) {
    console.warn(`[quota] could not record usage (${err?.name || "Error"})`);
  }
  return null;
}

/** For GET /api/usage/me: plan, and used/limit per metric for today and this month. */
async function statusFor(userOrId) {
  const user = await resolveUser(userOrId);
  const plan = planOf(user);
  const usage = await usageOf(user.id);
  const metrics = {};
  for (const feature of FEATURES) {
    if (Q.plans[plan][feature] === null) continue; // e.g. grammar on Plus = ai
    metrics[feature] = metricStatus(plan, feature, usage);
  }
  const brake = await brakeState();
  return {
    plan,
    day: turkeyDay(),
    metrics,
    voiceMaxSecondsPerMessage: Q.plans[plan].voiceMaxSecondsPerMessage,
    translationUnitChars: Q.translationUnitChars,
    paused: brake.allStopped || (plan === "free" && brake.freeStopped),
  };
}

/**
 * Message metadata for recipients when a translation was skipped for quota/budget:
 * the client shows a neutral "Çevrilmedi" (Not translated) label.
 * quota: { skipped: [targetLang], voice: true when the transcript itself was skipped }
 */
function untranslatedMeta(quota = {}) {
  if (quota.voice) return { untranslated: true };
  if (quota.skipped?.length) return { untranslated: true, untranslatedLangs: [...new Set(quota.skipped)] };
  return {};
}

/** What the sender's client is told: why nothing was translated, or an 80% warning. */
function quotaNotice(quota = {}) {
  const untranslated = !!quota.voice || (quota.skipped?.length || 0) > 0;
  if (!untranslated && !quota.warning) return null;
  return { code: untranslated ? quota.code || "QUOTA_EXCEEDED" : null, metric: quota.voice ? "voiceSeconds" : "translation", warning: quota.warning || null };
}

/** Test helper: forget the cached spend and the logged warnings. */
function _resetBrakeCache() {
  brakeCache = { day: null, micro: 0, at: 0 };
  warned.clear();
}

module.exports = {
  turkeyDay, planOf, metricFor, translationUnits,
  check, assertAvailable, charge, statusFor,
  recordSpend, brakeState, QuotaError, untranslatedMeta, quotaNotice, _resetBrakeCache,
};
