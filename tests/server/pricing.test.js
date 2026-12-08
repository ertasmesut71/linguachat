const fs = require("fs");
const path = require("path");
const request = require("supertest");

/**
 * Public pricing page (/pricing).
 * Prices: server/config/pricing.js. Limits: server/config/quotas.js. Both reach the
 * page through GET /api/usage/plans (no sign-in). A purchase button is offered only
 * when real payment works: BILLING_CHECKOUT_ENABLED=true + Stripe key + that period's
 * price id. Otherwise "coming soon".
 */

const mockCreate = jest.fn(async () => ({ id: "cs_test_1", url: "https://checkout.example/cs_test_1" }));
jest.mock("stripe", () => jest.fn(() => ({ checkout: { sessions: { create: mockCreate } } })));

const { buildApp } = require("../helpers/buildApp");
const pricing = require("../../server/config/pricing");
const Q = require("../../server/config/quotas");
const billing = require("../../server/modules/billing/billing.service");

const ROOT = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const ENV_KEYS = ["BILLING_CHECKOUT_ENABLED", "STRIPE_SECRET_KEY", "STRIPE_PRICE_PERSONAL", "STRIPE_PRICE_PERSONAL_YEARLY"];
let savedEnv;
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  mockCreate.mockClear();
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

const enableStripe = ({ yearly = false } = {}) => {
  process.env.BILLING_CHECKOUT_ENABLED = "true";
  process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
  process.env.STRIPE_PRICE_PERSONAL = "price_month_dummy";
  if (yearly) process.env.STRIPE_PRICE_PERSONAL_YEARLY = "price_year_dummy";
};

describe("Price config (server/config/pricing.js)", () => {
  const byId = Object.fromEntries(pricing.plans.map((p) => [p.id, p]));

  test("Free $0, Plus $2.99 a month / $24.99 a year, Family $4.99, Business $7.99 per user", () => {
    expect(pricing.defaultCurrency).toBe("USD");
    expect(byId.free.prices.USD).toEqual({ month: 0, year: 0 });
    expect(byId.plus.prices.USD).toEqual({ month: 2.99, year: 24.99 });
    expect(byId.family.prices.USD.month).toBe(4.99);
    expect(byId.business.prices.USD.month).toBe(7.99);
    expect(byId.business.perUser).toBe(true);
  });

  test("Family and Business are 'coming soon'; Free and Plus point at a quota plan", () => {
    expect(byId.family.comingSoon).toBe(true);
    expect(byId.business.comingSoon).toBe(true);
    expect(Q.plans[byId.free.quota]).toBeDefined();
    expect(Q.plans[byId.plus.quota]).toBeDefined();
  });

  test("the yearly Plus price saves 30% against 12 monthly payments", () => {
    const { month, year } = byId.plus.prices.USD;
    expect(Math.round((1 - year / (month * 12)) * 100)).toBe(30);
  });
});

describe("GET /api/usage/plans (public)", () => {
  let app;
  beforeAll(() => { ({ app } = buildApp()); });

  test("no sign-in needed; limits come from quotas.js, prices from pricing.js", async () => {
    const res = await request(app).get("/api/usage/plans");
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.plans).toEqual(JSON.parse(JSON.stringify(Q.plans)));
    expect(d.translationUnitChars).toBe(Q.translationUnitChars);
    expect(d.pricing.defaultCurrency).toBe("USD");
    expect(d.pricing.plans.map((p) => p.id)).toEqual(["free", "plus", "family", "business"]);
    const plus = d.pricing.plans.find((p) => p.id === "plus");
    expect(plus.prices.USD).toEqual({ month: 2.99, year: 24.99 });
    expect(plus.quota).toBe("plus");
  });

  test("without real payment configured, no plan offers a purchase", async () => {
    const res = await request(app).get("/api/usage/plans");
    for (const p of res.body.data.pricing.plans) expect(p.checkout).toEqual({ month: false, year: false });
  });

  test("Stripe key and price set but BILLING_CHECKOUT_ENABLED off → still no purchase", async () => {
    enableStripe({ yearly: true });
    delete process.env.BILLING_CHECKOUT_ENABLED;
    const res = await request(app).get("/api/usage/plans");
    expect(res.body.data.pricing.plans.find((p) => p.id === "plus").checkout).toEqual({ month: false, year: false });
  });

  test("enabled with only a monthly price → monthly purchase only; coming-soon plans never", async () => {
    enableStripe();
    let res = await request(app).get("/api/usage/plans");
    let plans = Object.fromEntries(res.body.data.pricing.plans.map((p) => [p.id, p]));
    expect(plans.plus.checkout).toEqual({ month: true, year: false });
    expect(plans.family.checkout).toEqual({ month: false, year: false });
    expect(plans.business.checkout).toEqual({ month: false, year: false });
    expect(plans.free.checkout).toEqual({ month: false, year: false });

    process.env.STRIPE_PRICE_PERSONAL_YEARLY = "price_year_dummy";
    res = await request(app).get("/api/usage/plans");
    plans = Object.fromEntries(res.body.data.pricing.plans.map((p) => [p.id, p]));
    expect(plans.plus.checkout).toEqual({ month: true, year: true });
  });

  test("never exposes Stripe price ids or env names", async () => {
    enableStripe({ yearly: true });
    const res = await request(app).get("/api/usage/plans");
    const body = JSON.stringify(res.body);
    expect(body).not.toMatch(/STRIPE|price_month_dummy|price_year_dummy|sk_test/);
  });
});

describe("Checkout session: monthly or yearly Plus", () => {
  test("uses the price id of the chosen period", async () => {
    enableStripe({ yearly: true });
    await billing.createCheckoutSession("u1", "a@example.com", "year");
    expect(mockCreate.mock.calls[0][0].line_items).toEqual([{ price: "price_year_dummy", quantity: 1 }]);
    await billing.createCheckoutSession("u1", null);
    expect(mockCreate.mock.calls[1][0].line_items).toEqual([{ price: "price_month_dummy", quantity: 1 }]);
  });

  test("an unknown period → 400; a period without real payment → 503; Stripe is not called", async () => {
    enableStripe();
    await expect(billing.createCheckoutSession("u1", null, "week")).rejects.toMatchObject({ statusCode: 400 });
    await expect(billing.createCheckoutSession("u1", null, "year")).rejects.toMatchObject({ statusCode: 503 });
    delete process.env.BILLING_CHECKOUT_ENABLED;
    await expect(billing.createCheckoutSession("u1", null, "month")).rejects.toMatchObject({ statusCode: 503 });
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe("Pricing page (client, source-level)", () => {
  const page = read("client/src/pages/PricingPage.jsx");
  const app = read("client/src/App.jsx");

  test("/pricing is a public route (not behind ProtectedRoute)", () => {
    expect(app).toContain('<Route path="/pricing" element={<PricingPage />} />');
  });

  test("reads plans from GET /api/usage/plans; no plan number is written in the page", () => {
    expect(page).toContain('api.get("/usage/plans")');
    // Style numbers (fontWeight: 800 …) are not plan numbers: drop them first.
    const code = page.replace(/\b(fontSize|fontWeight|maxWidth|minHeight|gap|padding|marginTop|borderRadius):\s*\d+/g, "");
    expect(code).not.toMatch(/\b(2\.99|24\.99|4\.99|7\.99|800|3000|3\.000|300|50)\b/);
  });

  test("monthly / yearly switch with the saving; coming soon instead of a purchase when unavailable", () => {
    expect(page).toContain("data-period={key}");
    expect(page).toContain('t("pricing.save", { pct: saving })');
    expect(page).toContain("p.checkout?.[period]");
    expect(page).toContain('t("pricing.comingSoon")');
    expect(page).toContain('{ interval: period }');
  });

  test("linked from sign-in, profile and the Plus promo", () => {
    expect(read("client/src/pages/LoginPage.jsx")).toContain('<Link to="/pricing"');
    expect(read("client/src/pages/ProfilePage.jsx")).toContain('navigate("/pricing")');
    expect(read("client/src/components/PlusPromo.jsx")).toContain('navigate("/pricing")');
  });
});
