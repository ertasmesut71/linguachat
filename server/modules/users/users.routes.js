const { Router } = require("express");
const { z } = require("zod");
const { validate } = require("../../middleware/validate");
const { authenticate } = require("../../middleware/authenticate");
const { authLimiter, otpLimiter } = require("../../middleware/rateLimit");
const usersController = require("./users.controller");

const router = Router();

// All user routes require authentication
router.use(authenticate);

// ─── Validation Schemas ───

const SUPPORTED_LANGUAGES = [
  "en", "tr", "es", "fr", "de", "ja", "zh", "ar", "ko", "pt", "ru", "hi",
  "it", "nl", "pl", "sv", "da", "fi", "no", "el", "cs", "ro", "hu", "th",
  "vi", "id", "ms", "uk", "bg", "hr", "sk", "sl",
];

// Interface languages the client has dictionaries for (client/src/i18n).
const UI_LANGUAGES = ["tr", "en"];

const updateProfileSchema = z.object({
  displayName: z
    .string()
    .min(1, "Display name is required")
    .max(100, "Display name too long")
    .trim()
    .optional(),
  bio: z
    .string()
    .max(500, "Bio too long")
    .optional(),
  avatarUrl: z
    .string()
    .url("Invalid avatar URL")
    .max(500)
    .optional()
    .nullable(),
  primaryLang: z
    .enum(SUPPORTED_LANGUAGES, {
      errorMap: () => ({ message: "Unsupported language" }),
    })
    .optional(),
  // Interface language; null = follow the device language. Separate from primaryLang.
  uiLang: z
    .enum(UI_LANGUAGES, {
      errorMap: () => ({ message: "Unsupported interface language" }),
    })
    .nullable()
    .optional(),
});

const updateStatusSchema = z.object({
  status: z.enum(["online", "away", "offline", "do_not_disturb"], {
    errorMap: () => ({ message: "Invalid status" }),
  }),
});

const updateLanguageSchema = z.object({
  primaryLang: z.enum(SUPPORTED_LANGUAGES, {
    errorMap: () => ({ message: "Unsupported language" }),
  }),
});

// Account deletion (KVKK): re-authenticate with password OR the SMS code.
const deleteAccountSchema = z.object({
  password: z.string().min(1).max(128).optional(),
  otpCode: z.string().length(6, "Code must be 6 digits").optional(),
  confirm: z.literal(true, {
    errorMap: () => ({ message: "Deletion must be confirmed" }),
  }),
});

// Set (SMS-only account) or change the password.
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128).optional(),
  otpCode: z.string().length(6, "Code must be 6 digits").optional(),
  newPassword: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password too long"),
});

// ─── Routes ───

// Current user profile
router.get("/me/profile", usersController.getMyProfile);
router.patch("/me/profile", validate(updateProfileSchema), usersController.updateMyProfile);
router.patch("/me/status", validate(updateStatusSchema), usersController.updateMyStatus);
router.patch("/me/language", validate(updateLanguageSchema), usersController.updateMyLanguage);
router.post("/me/avatar", usersController.uploadAvatar);
router.post("/me/password/otp", otpLimiter, usersController.requestSetPasswordOtp);
router.post("/me/password", authLimiter, validate(changePasswordSchema), usersController.changeMyPassword);
router.post("/me/delete/otp", otpLimiter, usersController.requestDeleteOtp);
router.post("/me/delete", authLimiter, validate(deleteAccountSchema), usersController.deleteMyAccount);
// Terms of Use (current version) + 18+ confirmation, for accounts asked again on sign-in.
router.post("/me/terms", validate(z.object({
  termsAccepted: z.literal(true, { errorMap: () => ({ message: "Accepting the Terms of Use is required" }) }),
  ageConfirmed: z.literal(true, { errorMap: () => ({ message: "You must be 18 or older" }) }),
})), usersController.acceptTerms);

// User discovery
router.get("/search", usersController.searchUsers);
router.get("/", usersController.listUsers);
router.get("/:id", usersController.getUserById);

// Block / Report (H)
router.get("/:id/block-status", usersController.getBlockStatus);
router.post("/:id/block", usersController.blockUser);
router.delete("/:id/block", usersController.unblockUser);
router.post("/:id/report", validate(z.object({
  reason: z.string().min(1, "Reason required").max(1000).trim(),
})), usersController.reportUser);

module.exports = router;
