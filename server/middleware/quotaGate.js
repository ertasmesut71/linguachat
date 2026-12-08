const usage = require("../modules/usage/usage.service");

/**
 * Route guard for a paid AI action: 429 (QUOTA_EXCEEDED / DAILY_BUDGET_REACHED) when the
 * user's quota or today's API budget is used up; otherwise the action runs and is counted
 * once it succeeds (2xx). Failed actions are not counted.
 * feature: "ai" | "aiDoc" (document summary/question, also counted as ai) | "grammar".
 */
function quotaGate(feature) {
  return async (req, res, next) => {
    try {
      await usage.assertAvailable(req.user || req.userId, feature);
    } catch (err) {
      return next(err);
    }
    res.on("finish", () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        usage.charge(req.user || req.userId, feature, 1).catch(() => {});
      }
    });
    next();
  };
}

module.exports = { quotaGate };
