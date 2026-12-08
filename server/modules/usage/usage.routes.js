const { Router } = require("express");
const { authenticate } = require("../../middleware/authenticate");
const usage = require("./usage.service");
const Q = require("../../config/quotas");

const router = Router();

// Plan limits (for the pricing page later): numbers only.
router.get("/plans", (req, res) => {
  res.json({ status: "success", data: { plans: Q.plans, translationUnitChars: Q.translationUnitChars } });
});

router.use(authenticate);

// The signed-in user's usage today and this month (profile meter).
router.get("/me", async (req, res, next) => {
  try {
    res.json({ status: "success", data: await usage.statusFor(req.user || req.userId) });
  } catch (err) { next(err); }
});

module.exports = router;
