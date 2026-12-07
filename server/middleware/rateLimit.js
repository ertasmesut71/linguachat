const rateLimit = require("express-rate-limit");

/**
 * Creates a rate limiter with consistent error format.
 */
function createLimiter(opts) {
  return rateLimit({
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429).json({
        status: "error",
        statusCode: 429,
        code: "RATE_LIMITED",
        message: opts.message || "Too many requests. Please slow down.",
      });
    },
    ...opts,
  });
}

// General API: 100 requests per minute per IP
const apiLimiter = createLimiter({
  windowMs: 60 * 1000,
  max: 100,
  message: "Too many API requests. Limit: 100/minute.",
});

// Session checks: GET /auth/me (every app start / reload) and POST /auth/refresh
// (token renewal). Not sign-in attempts: they need a valid signed token, so they
// cannot be used to guess passwords. Own, wide limit so frequent reloads and many
// users behind one office network are not blocked.
const SESSION_CHECK_PATHS = new Set(["/api/auth/me", "/api/auth/refresh"]);
const isSessionCheck = (req) => SESSION_CHECK_PATHS.has((req.originalUrl || "").split("?")[0]);
const sessionLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 600,
  message: "Too many session checks. Please wait a moment.",
});

// Auth endpoints: 10 attempts per 15 minutes per IP (brute force protection).
// Session checks are skipped here (sessionLimiter above).
const authLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many authentication attempts. Try again in 15 minutes.",
  skip: isSessionCheck,
});

// QR login (pairing): separate from authLimiter, so waiting for approval does not
// use up the sign-in attempts. A status check needs the secret nonce, so it cannot
// be used to guess codes; these limits only stop runaway clients.
const pairingCreateLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: "Too many QR codes requested. Try again in a few minutes.",
});
const pairingPollLimiter = createLimiter({
  windowMs: 60 * 1000,
  max: 60,
  message: "Too many QR status checks. Please slow down.",
});

// AI/Translation endpoints: 30 per minute per IP (expensive API calls)
const aiLimiter = createLimiter({
  windowMs: 60 * 1000,
  max: 30,
  message: "AI request limit reached. Limit: 30/minute.",
});

// Media upload: 20 per minute per IP
const uploadLimiter = createLimiter({
  windowMs: 60 * 1000,
  max: 20,
  message: "Upload limit reached. Limit: 20/minute.",
});

// Voice upload: 10 per minute per IP (large payloads)
const voiceLimiter = createLimiter({
  windowMs: 60 * 1000,
  max: 10,
  message: "Voice upload limit reached. Limit: 10/minute.",
});

// Media/audio READ (image preview, file download, audio playback).
// These happen frequently: a single chat with 10 images triggers 10 GETs per
// viewer per load. Separate limiter with a much higher threshold.
const mediaReadLimiter = createLimiter({
  windowMs: 60 * 1000,
  max: 300,
  message: "Media request limit reached. Limit: 300/minute.",
});

// OTP brute-force: 5 attempts per 10 minutes per IP
const otpLimiter = createLimiter({
  windowMs: 10 * 60 * 1000,
  max: 5,
  message: "Too many OTP attempts. Try again in 10 minutes.",
});

// Billing: 10 per minute per IP
const billingLimiter = createLimiter({
  windowMs: 60 * 1000,
  max: 10,
  message: "Too many billing requests. Limit: 10/minute.",
});

module.exports = {
  apiLimiter,
  authLimiter,
  sessionLimiter,
  pairingCreateLimiter,
  pairingPollLimiter,
  aiLimiter,
  uploadLimiter,
  voiceLimiter,
  mediaReadLimiter,
  otpLimiter,
  billingLimiter,
};
