/**
 * Plan prices for the pricing page: the one place for these numbers.
 * What each plan includes (the limits) lives in quotas.js; `quota` names that plan.
 *
 * prices: per currency, so a TRY price can be added later next to USD, e.g.
 *   prices: { USD: { month: 2.99, year: 24.99 }, TRY: { month: 99, year: 799 } }
 * A plan without a `year` price is shown with its monthly price only.
 *
 * Purchase button: shown for a plan and period only when real payment works, i.e.
 * BILLING_CHECKOUT_ENABLED=true and the Stripe key and that period's price id are set
 * (stripePriceEnv names the env var holding the Stripe price id). Otherwise the page
 * says "coming soon". comingSoon plans never get a purchase button.
 */
module.exports = {
  defaultCurrency: "USD",
  plans: [
    { id: "free", quota: "free", prices: { USD: { month: 0, year: 0 } } },
    {
      id: "plus",
      quota: "plus",
      prices: { USD: { month: 2.99, year: 24.99 } },
      stripePriceEnv: { month: "STRIPE_PRICE_PERSONAL", year: "STRIPE_PRICE_PERSONAL_YEARLY" },
    },
    { id: "family", comingSoon: true, prices: { USD: { month: 4.99 } } },
    { id: "business", comingSoon: true, perUser: true, prices: { USD: { month: 7.99 } } },
  ],
};
