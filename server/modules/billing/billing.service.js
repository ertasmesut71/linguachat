const Stripe = require("stripe");
const store = require("../../db/store");
const ApiError = require("../../utils/ApiError");
const pricing = require("../../config/pricing");

const BASE_URL    = process.env.CLIENT_URL || "https://linguachat-7pfh.onrender.com";
const SUCCESS_URL = `${BASE_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`;
const CANCEL_URL  = `${BASE_URL}/payment/cancel`;

let stripeClient = null;

// Created on first use so the server still boots when Stripe is not configured.
function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) throw ApiError.unavailable("Billing is not configured");
  if (!stripeClient) stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
  return stripeClient;
}

const INTERVALS = ["month", "year"];

/** Stripe price id for a plan and period (from config/pricing.js stripePriceEnv), or null. */
function stripePriceFor(planId, interval) {
  const plan = pricing.plans.find((p) => p.id === planId);
  const envName = plan && !plan.comingSoon && plan.stripePriceEnv?.[interval];
  return (envName && process.env[envName]) || null;
}

/** True only when real payment can be taken for this plan and period. */
function checkoutAvailable(planId, interval) {
  return process.env.BILLING_CHECKOUT_ENABLED === "true"
    && !!process.env.STRIPE_SECRET_KEY
    && !!stripePriceFor(planId, interval);
}

class BillingService {
  /**
   * Start a Stripe Checkout session for the personal (Plus) subscription.
   * The userId is stored on the session and on the subscription so the
   * webhook can find the user again.
   * @param {"month"|"year"} interval
   * @returns {{ id: string, url: string }}
   */
  async createCheckoutSession(userId, email, interval = "month") {
    if (!INTERVALS.includes(interval)) throw ApiError.badRequest("Unknown billing period");
    if (!checkoutAvailable("plus", interval)) throw ApiError.unavailable("Billing is not configured");
    const stripe = getStripe();
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: stripePriceFor("plus", interval), quantity: 1 }],
      success_url: SUCCESS_URL,
      cancel_url: CANCEL_URL,
      client_reference_id: userId,
      ...(email ? { customer_email: email } : {}),
      metadata: { userId },
      subscription_data: { metadata: { userId } },
    });
    return { id: session.id, url: session.url };
  }

  /**
   * Verify and handle a Stripe webhook event.
   * @param {Buffer} rawBody   the unparsed request body
   * @param {string} signature the Stripe-Signature header
   * @returns {{ received: true, type: string, handled: boolean }}
   */
  async handleWebhook(rawBody, signature) {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) throw ApiError.unavailable("Billing webhook is not configured");
    if (!signature) throw ApiError.badRequest("Missing Stripe signature");

    let event;
    try {
      event = getStripe().webhooks.constructEvent(rawBody, signature, secret);
    } catch (err) {
      throw ApiError.badRequest(`Webhook signature verification failed: ${err.message}`);
    }

    const statusByEvent = {
      "customer.subscription.created": "active",
      "customer.subscription.deleted": "free",
    };
    const newStatus = statusByEvent[event.type];
    if (!newStatus) return { received: true, type: event.type, handled: false };

    const userId = event.data?.object?.metadata?.userId;
    if (!userId) return { received: true, type: event.type, handled: false };

    await store.updateUser(userId, { subscriptionStatus: newStatus });
    return { received: true, type: event.type, handled: true };
  }

  /**
   * Account deletion: cancel every live Stripe subscription of this user.
   * Subscriptions are found by the metadata.userId set in createCheckoutSession
   * (no subscription id is stored locally). Throws 503 on any Stripe error so
   * the caller can refuse to delete the account — a deleted account must never
   * keep being charged.
   * @returns {{ skipped: boolean, canceled: string[] }}
   */
  async cancelSubscriptionsForUser(userId) {
    if (!process.env.STRIPE_SECRET_KEY) return { skipped: true, canceled: [] };
    const LIVE = new Set(["active", "trialing", "past_due", "unpaid", "incomplete"]);
    try {
      const stripe = getStripe();
      const found = await stripe.subscriptions.search({ query: `metadata['userId']:'${userId}'`, limit: 100 });
      const canceled = [];
      for (const sub of found.data || []) {
        if (!LIVE.has(sub.status)) continue;
        await stripe.subscriptions.cancel(sub.id);
        canceled.push(sub.id);
      }
      return { skipped: false, canceled };
    } catch (err) {
      console.error("[billing] subscription cancel for account deletion failed:", err?.message || err);
      throw ApiError.unavailable("Could not cancel your subscription. Your account was not deleted — please try again later.");
    }
  }
}

module.exports = new BillingService();
module.exports.checkoutAvailable = checkoutAvailable;
