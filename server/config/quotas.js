/**
 * Usage quotas and the daily API budget: the one place for these numbers.
 * The quota service, GET /api/usage/me and (later) the pricing page read from here.
 *
 * Units
 * - translation: each started 500 characters of the source text sent to the model = 1.
 *   Cached translations are not counted. In a group every target language that is
 *   actually translated counts separately. The sender pays; a recipient's own
 *   (re)translation is paid by the recipient.
 * - voiceSeconds: seconds of audio sent to speech-to-text.
 * - ai: Plus AI actions (smart replies, summaries, tasks, rewrite, grammar, OCR,
 *   document summary and question). aiDoc: document summary and question, also
 *   counted in ai.
 * - grammar: the free plan's grammar checks (on Plus grammar counts as ai).
 * Days and months start at 00:00 Turkey time. null = no limit for that period.
 */
const num = (v, fallback) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 ? n : fallback;
};

module.exports = {
  timeZone: "Europe/Istanbul",
  translationUnitChars: 500,
  warnAt: 0.8,

  plans: {
    free: {
      translation: { day: 50, month: 800 },
      voiceSeconds: { day: null, month: 10 * 60 },
      voiceMaxSecondsPerMessage: 60,
      ai: { day: null, month: 0 },
      aiDoc: { day: null, month: 0 },
      grammar: { day: null, month: 30 },
    },
    plus: {
      translation: { day: 300, month: 3000 },
      voiceSeconds: { day: null, month: 40 * 60 },
      voiceMaxSecondsPerMessage: 120,
      ai: { day: null, month: 100 },
      aiDoc: { day: null, month: 10 },
      grammar: null, // counted as ai
    },
  },

  // Emergency brake on what the APIs cost in one Turkey day (all users together).
  // Over the budget: free users' paid actions stop for the day, Plus continues.
  // Over the hard limit: paid actions stop for everyone. A log warning at 80% of each.
  brake: {
    dailyBudgetUsd: num(process.env.API_DAILY_BUDGET_USD, 3),
    hardLimitUsd: num(process.env.API_DAILY_HARD_LIMIT_USD, 10),
    warnAt: 0.8,
  },
};
