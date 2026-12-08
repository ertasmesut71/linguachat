const { Router } = require("express");
const { authenticate } = require("../../middleware/authenticate");
const usage = require("./usage.service");
const Q = require("../../config/quotas");
const pricing = require("../../config/pricing");
const { checkoutAvailable } = require("../billing/billing.service");

const router = Router();

// Plan limits and prices for the public pricing page: numbers only, no sign-in.
// checkout[period] says whether a real purchase is possible right now.
router.get("/plans", (req, res) => {
  const pricingPlans = pricing.plans.map((p) => ({
    id: p.id,
    quota: p.quota || null,
    comingSoon: !!p.comingSoon,
    perUser: !!p.perUser,
    prices: p.prices,
    checkout: { month: checkoutAvailable(p.id, "month"), year: checkoutAvailable(p.id, "year") },
  }));
  res.json({
    status: "success",
    data: {
      plans: Q.plans,
      translationUnitChars: Q.translationUnitChars,
      pricing: { defaultCurrency: pricing.defaultCurrency, plans: pricingPlans },
    },
  });
});

router.use(authenticate);

// The signed-in user's usage today and this month (profile meter).
router.get("/me", async (req, res, next) => {
  try {
    res.json({ status: "success", data: await usage.statusFor(req.user || req.userId) });
  } catch (err) { next(err); }
});

module.exports = router;
