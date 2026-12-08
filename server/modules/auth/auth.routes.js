const { Router } = require("express");
const { z } = require("zod");
const { validate } = require("../../middleware/validate");
const { authenticate } = require("../../middleware/authenticate");
const { otpLimiter, sessionLimiter } = require("../../middleware/rateLimit");
const authController = require("./auth.controller");

const router = Router();

// ─── Validation Schemas ───

const SUPPORTED_LANGUAGES = [
  "en", "tr", "es", "fr", "de", "ja", "zh", "ar", "ko", "pt", "ru", "hi",
  "it", "nl", "pl", "sv", "da", "fi", "no", "el", "cs", "ro", "hu", "th",
  "vi", "id", "ms", "uk", "bg", "hr", "sk", "sl",
];

const registerSchema = z.object({
  email: z
    .string()
    .email("Invalid email address")
    .max(255, "Email too long")
    .optional()
    .nullable(),
  phoneNumber: z
    .string()
    .min(7, "Phone number too short")
    .max(20, "Phone number too long")
    .optional()
    .nullable(),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password too long"),
  displayName: z
    .string()
    .min(1, "Display name is required")
    .max(100, "Display name too long")
    .trim(),
  primaryLang: z
    .enum(SUPPORTED_LANGUAGES, {
      errorMap: () => ({ message: "Unsupported language" }),
    })
    .default("en"),
  // KVKK consent is mandatory for every signup; only a real boolean true passes.
  kvkkAccepted: z.literal(true, {
    errorMap: () => ({ message: "KVKK consent is required" }),
  }),
  // Terms of Use and the 18+ confirmation: both mandatory, only a real true passes.
  termsAccepted: z.literal(true, {
    errorMap: () => ({ message: "Accepting the Terms of Use is required" }),
  }),
  ageConfirmed: z.literal(true, {
    errorMap: () => ({ message: "You must be 18 or older" }),
  }),
}).refine((data) => data.email || data.phoneNumber, {
  message: "Email or phone number is required",
});

const loginSchema = z.object({
  // 'identifier' is the preferred field — can be email or phone.
  // 'email' is kept for backward compatibility with existing clients.
  identifier: z.string().min(1).optional(),
  email: z.string().optional(),
  password: z.string().min(1, "Password is required"),
}).refine((data) => data.identifier || data.email, {
  message: "Email or phone number is required",
});

const requestPasswordResetSchema = z.object({
  email: z.string().email("Invalid email address").max(255),
});

const resetPasswordSchema = z.object({
  token: z.string().min(16, "Invalid reset token").max(256),
  newPassword: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password too long"),
});

// ─── Routes ───

// Public routes
router.post("/register", validate(registerSchema), authController.register);
router.post("/login", validate(loginSchema), authController.login);
router.post("/refresh", sessionLimiter, authController.refresh);

// D3 — Password reset (public)
router.post("/request-password-reset", validate(requestPasswordResetSchema), authController.requestPasswordReset);
router.post("/reset-password", validate(resetPasswordSchema), authController.resetPassword);

// Password reset by SMS (accounts with a phone number). otpLimiter: 5 / 10 min / IP.
const smsResetRequestSchema = z.object({
  phone: z.string().min(7).max(20),
});
const smsResetConfirmSchema = z.object({
  phone: z.string().min(7).max(20),
  code: z.string().length(6, "Code must be 6 digits"),
  newPassword: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password too long"),
});
router.post("/password-reset/sms/request", otpLimiter, validate(smsResetRequestSchema), authController.requestPasswordResetSms);
router.post("/password-reset/sms/confirm", otpLimiter, validate(smsResetConfirmSchema), authController.resetPasswordWithSms);

// OTP — phone verification and OTP-based login
const otpRequestSchema = z.object({
  phone: z.string().min(7).max(20),
  purpose: z.enum(["verify", "login", "signup"]).default("verify"),
});

const otpVerifySchema = z.object({
  phone: z.string().min(7).max(20),
  code: z.string().length(6, "Code must be 6 digits"),
  purpose: z.enum(["verify", "login", "signup"]).default("verify"),
  displayName: z.string().min(1).max(100).optional(),
  primaryLang: z.string().max(10).optional(),
  kvkkAccepted: z.boolean().optional(),
  termsAccepted: z.boolean().optional(),
  ageConfirmed: z.boolean().optional(),
}).refine((data) => data.purpose !== "signup" || data.kvkkAccepted === true, {
  // Checked here (before the OTP is consumed) so a missing consent does not burn the code.
  message: "KVKK consent is required",
  path: ["kvkkAccepted"],
}).refine((data) => data.purpose !== "signup" || data.termsAccepted === true, {
  message: "Accepting the Terms of Use is required",
  path: ["termsAccepted"],
}).refine((data) => data.purpose !== "signup" || data.ageConfirmed === true, {
  message: "You must be 18 or older",
  path: ["ageConfirmed"],
});

router.post("/otp/request", validate(otpRequestSchema), authController.requestOtp);
router.post("/otp/verify", validate(otpVerifySchema), authController.verifyOtp);

// Protected routes
router.post("/logout", authenticate, authController.logout);
router.get("/me", sessionLimiter, authenticate, authController.me);

module.exports = router;
