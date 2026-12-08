const store = require("../../db/store");
const { hashPassword, comparePassword } = require("../../utils/hash");
const { signAccessToken, signRefreshToken, verifyToken } = require("../../utils/jwt");
const ApiError = require("../../utils/ApiError");
const crypto = require("crypto");
const { normalizePhone } = require("../../utils/phone");
const { KVKK_VERSION } = require("../../utils/kvkk");
const { TERMS_VERSION } = require("../../utils/terms");
const otpService = require("../../utils/otp");
const { closeUserSockets, isTokenRevoked } = require("../../utils/sessions");
const { assertAccountActive } = require("../../utils/accountStatus");

const SMS_RESET_PURPOSE = "reset_password";

// Per-number limit for SMS reset requests, applied in the background (the
// IP-based otpLimiter on the route still applies in front). Stored in the
// database (sms_rate_limits) so it holds across restarts and instances:
// 5 requests per number per 10 minutes. Only an HMAC-SHA256 of the number is
// stored. Rows are purged periodically (see purgeOldSmsRateLimits).
const RESET_SMS_MAX_PER_NUMBER = 5;
const RESET_SMS_WINDOW_MS = 10 * 60 * 1000;
const SMS_RATE_LIMIT_RETENTION_MS = 60 * 60 * 1000; // rows older than this are deleted
const pendingResetSms = new Set();  // in-flight background jobs (tests flush them)

function hashPhoneForRateLimit(phone) {
  return crypto.createHmac("sha256", process.env.JWT_SECRET || "").update(`sms-rate:${phone}`).digest("hex");
}

// Throws on a DB error — the background job then sends nothing (fails closed).
async function allowResetSmsForNumber(phone) {
  const phoneHash = hashPhoneForRateLimit(phone);
  const recent = await store.countRecentSmsRateLimits(phoneHash, SMS_RESET_PURPOSE, RESET_SMS_WINDOW_MS);
  if (recent >= RESET_SMS_MAX_PER_NUMBER) return false;
  await store.recordSmsRateLimit(phoneHash, SMS_RESET_PURPOSE);
  return true;
}

// Password reset tokens expire in 1 hour
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

class AuthService {
  /**
   * Register a new user.
   * Accepts email and/or phoneNumber. At least one identifier is required.
   * @returns {{ user, accessToken, refreshToken }}
   */
  async register({ email, phoneNumber, password, displayName, primaryLang, kvkkAccepted, termsAccepted, ageConfirmed }) {
    if (!email && !phoneNumber) {
      throw ApiError.badRequest("Email or phone number is required");
    }
    // Second guard behind the route schemas: no account without KVKK consent,
    // the Terms of Use and the 18+ confirmation.
    if (kvkkAccepted !== true) {
      throw ApiError.badRequest("KVKK consent is required");
    }
    if (termsAccepted !== true) {
      throw ApiError.badRequest("Accepting the Terms of Use is required");
    }
    if (ageConfirmed !== true) {
      throw ApiError.badRequest("You must be 18 or older");
    }

    // Check email uniqueness
    if (email) {
      const existing = await store.findUserByEmail(email);
      if (existing) throw ApiError.conflict("An account with this email already exists");
    }

    // Normalize + check phone uniqueness
    let normalizedPhone = null;
    if (phoneNumber) {
      normalizedPhone = normalizePhone(phoneNumber);
      if (!normalizedPhone) throw ApiError.badRequest("Invalid phone number format");
      const existing = await store.findUserByPhone(normalizedPhone);
      if (existing) throw ApiError.conflict("An account with this phone number already exists");
    }

    // Password is optional (passwordless phone registration via OTP)
    const passwordHash = password ? await hashPassword(password) : null;
    const user = await store.createUser({
      email: email || null,
      phoneNumber: normalizedPhone,
      passwordHash,
      displayName,
      primaryLang: primaryLang || "en",
      kvkkAcceptedAt: new Date(),
      kvkkVersion: KVKK_VERSION,
      termsAcceptedAt: new Date(),
      termsVersion: TERMS_VERSION,
    });

    const accessToken = signAccessToken({ id: user.id, role: user.role, tokenVersion: user.tokenVersion });
    const refreshToken = signRefreshToken({ id: user.id, tokenVersion: user.tokenVersion });
    await this._storeRefreshToken(user.id, refreshToken);
    await store.updateUserStatus(user.id, "online");

    return { user, accessToken, refreshToken };
  }

  /**
   * Log in with (email OR phone) + password.
   * The `identifier` field is auto-detected: if it contains '@', treated
   * as email; if it's mostly digits, treated as phone; otherwise email.
   * @returns {{ user, accessToken, refreshToken }}
   */
  async login({ identifier, email, password }) {
    // Support both { identifier } and legacy { email } patterns
    const id = identifier || email;
    if (!id) throw ApiError.badRequest("Email or phone number is required");

    let userWithPassword = null;
    const looksLikePhone = /^\+?\d[\d\s\-().]{5,}$/.test(id.trim());

    if (looksLikePhone) {
      const normalized = normalizePhone(id);
      if (normalized) userWithPassword = await store.findUserByPhoneWithPassword(normalized);
    }
    // If not found by phone, try email
    if (!userWithPassword) {
      userWithPassword = await store.findUserByEmailWithPassword(id);
    }

    if (!userWithPassword) {
      throw ApiError.unauthorized("Invalid credentials").withCode("INVALID_CREDENTIALS");
    }

    // Passwordless accounts cannot use password login
    if (!userWithPassword.passwordHash) {
      throw ApiError.unauthorized("This account uses passwordless login. Please sign in with SMS code.").withCode("PASSWORDLESS_ACCOUNT");
    }

    const valid = await comparePassword(password, userWithPassword.passwordHash);
    if (!valid) {
      throw ApiError.unauthorized("Invalid credentials").withCode("INVALID_CREDENTIALS");
    }

    const user = await store.findUserById(userWithPassword.id);
    // Only after the password is checked, so the status is not shown to anyone else.
    assertAccountActive(user);
    const accessToken = signAccessToken({ id: user.id, role: user.role, tokenVersion: user.tokenVersion });
    const refreshToken = signRefreshToken({ id: user.id, tokenVersion: user.tokenVersion });
    await this._storeRefreshToken(user.id, refreshToken);
    await store.updateUserStatus(user.id, "online");

    return { user, accessToken, refreshToken };
  }

  /**
   * Refresh the access token using a valid refresh token.
   * Implements refresh token rotation.
   */
  async refreshTokens(oldRefreshToken) {
    let decoded;
    try {
      decoded = verifyToken(oldRefreshToken);
    } catch {
      throw ApiError.unauthorized("Invalid refresh token");
    }

    if (decoded.type !== "refresh") {
      throw ApiError.unauthorized("Invalid token type");
    }

    const tokenHash = this._hashToken(oldRefreshToken);
    const storedToken = await store.findRefreshToken(tokenHash);
    if (!storedToken) {
      // Reuse of a revoked refresh token = possible theft → revoke them all.
      // Exception: a token revoked by a password reset/change is EXPECTED to come
      // back from the user's other devices; treating that as theft would also
      // kill the session created after the change.
      const owner = await store.findUserById(decoded.sub);
      if (!isTokenRevoked(decoded, owner)) {
        await store.revokeAllUserRefreshTokens(decoded.sub);
      }
      throw ApiError.unauthorized("Refresh token has been revoked");
    }

    await store.revokeRefreshToken(tokenHash);

    const user = await store.findUserById(decoded.sub);
    if (!user || user.deletedAt || isTokenRevoked(decoded, user)) {
      throw ApiError.unauthorized("User no longer exists");
    }
    assertAccountActive(user);

    const accessToken = signAccessToken({ id: user.id, role: user.role, tokenVersion: user.tokenVersion });
    const refreshToken = signRefreshToken({ id: user.id, tokenVersion: user.tokenVersion });
    await this._storeRefreshToken(user.id, refreshToken);

    return { accessToken, refreshToken };
  }

  /**
   * Log out — revoke refresh token and set user offline.
   */
  async logout(userId, refreshToken) {
    if (refreshToken) {
      const tokenHash = this._hashToken(refreshToken);
      await store.revokeRefreshToken(tokenHash);
    }
    await store.updateUserStatus(userId, "offline");
  }

  /**
   * Get the current authenticated user's profile.
   */
  async me(userId) {
    const user = await store.findUserById(userId);
    if (!user) {
      throw ApiError.notFound("User");
    }
    return user;
  }

  // ═══════════════════════════════════════════════
  // D3 — Password reset
  // ═══════════════════════════════════════════════

  /**
   * Start a password reset flow.
   *
   * Security model:
   *  - ALWAYS returns the same shape regardless of whether the email exists
   *    (prevents account enumeration).
   *  - Revokes any outstanding (unconsumed) reset tokens for that user so
   *    only the newest link is valid.
   *  - Generates a 32-byte URL-safe token, hashes it with sha256, stores
   *    only the hash. The plain token is the return value.
   *  - Token expires in 1 hour.
   *
   * In production, the caller (controller) should email the plain token as
   * a link and NOT return it in the HTTP response. For now — since no SMTP
   * service is wired — the controller returns the token in the response
   * ONLY in non-production env, marked clearly as a dev convenience.
   *
   * @returns {{ token: string|null, expiresAt: string|null, userExists: boolean }}
   *   When the user exists: plain token + expiry.
   *   When the user does not exist: { token: null, expiresAt: null }.
   *   The caller must NOT leak userExists to untrusted clients.
   */
  async requestPasswordReset(email) {
    if (!email || typeof email !== "string") {
      throw ApiError.badRequest("Email is required");
    }
    const normalized = email.toLowerCase().trim();
    const user = await store.findUserByEmail(normalized);
    if (!user) {
      return { token: null, expiresAt: null, userExists: false };
    }

    // Invalidate any outstanding tokens — only the newest link works.
    await store.revokeUserPasswordResetTokens(user.id);

    const plainToken = crypto.randomBytes(32).toString("base64url");
    const tokenHash = this._hashToken(plainToken);
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);

    await store.createPasswordResetToken({
      userId: user.id,
      tokenHash,
      expiresAt,
    });

    return {
      token: plainToken,
      expiresAt: expiresAt.toISOString(),
      userExists: true,
    };
  }

  /**
   * Complete a password reset: verify the token, check expiry and reuse,
   * hash + store the new password, mark the token consumed, revoke ALL
   * refresh tokens for the user so any existing sessions are force-logged
   * out (standard security practice).
   */
  async resetPassword(plainToken, newPassword) {
    if (!plainToken || typeof plainToken !== "string") {
      throw ApiError.badRequest("Reset token is required");
    }
    if (!newPassword || typeof newPassword !== "string" || newPassword.length < 8) {
      throw ApiError.badRequest("New password must be at least 8 characters");
    }

    const tokenHash = this._hashToken(plainToken);
    const stored = await store.findPasswordResetTokenByHash(tokenHash);
    if (!stored) {
      throw ApiError.badRequest("Invalid or expired reset token");
    }
    if (stored.consumedAt) {
      throw ApiError.badRequest("Reset token has already been used");
    }
    if (new Date(stored.expiresAt) < new Date()) {
      throw ApiError.badRequest("Reset token has expired");
    }

    const user = await store.findUserById(stored.userId);
    if (!user || user.deletedAt) {
      throw ApiError.badRequest("User no longer exists");
    }

    // One transaction: new password, token_version + 1 (every older access and
    // refresh token is rejected), refresh tokens revoked, reset links consumed
    // (including this one).
    const passwordHash = await hashPassword(newPassword);
    await store.changePasswordAndRevokeSessions(user.id, passwordHash);

    // Mark the token consumed so it can't be reused (already done in the transaction)
    await store.consumePasswordResetToken(tokenHash);

    // Open sockets on every instance
    closeUserSockets(user.id);

    return { userId: user.id, email: user.email };
  }

  // ═══════════════════════════════════════════════
  // SMS password reset (accounts with a phone number)
  // ═══════════════════════════════════════════════

  /**
   * Request a reset code by SMS — enumeration-safe.
   * Only the number's FORMAT is checked here; the caller answers at once with
   * the same status and body for every well-formed number (registered,
   * unregistered, deleted, over the per-number limit). Account lookup, the
   * per-number limit and the SMS itself run in the background, so the response
   * time does not depend on any of them (or on Twilio). Nothing is returned.
   */
  requestPasswordResetSms(rawPhone) {
    const phone = normalizePhone(rawPhone);
    if (!phone) throw ApiError.badRequest("Invalid phone number");
    const job = this._sendResetSmsInBackground(phone)
      .catch((err) => console.error("[auth] SMS password reset (background) failed:", err?.message || err))
      .finally(() => pendingResetSms.delete(job));
    pendingResetSms.add(job);
  }

  async _sendResetSmsInBackground(phone) {
    if (!(await allowResetSmsForNumber(phone))) return; // per-number limit — silent
    const user = await store.findUserByPhone(phone);
    if (!user || user.deletedAt) return;
    // otp.js never logs the code or the number in production
    await otpService.requestOtp(phone, SMS_RESET_PURPOSE);
  }

  /** Delete SMS rate-limit rows older than the retention period (run hourly). */
  async purgeOldSmsRateLimits() {
    return store.deleteOldSmsRateLimits(SMS_RATE_LIMIT_RETENTION_MS);
  }

  /** Tests only: wait until every background reset-SMS job has finished. */
  async _flushBackgroundForTests() {
    while (pendingResetSms.size) await Promise.allSettled([...pendingResetSms]);
  }

  /**
   * Verify the SMS code and set the new password. Works for accounts with or
   * without a password (an SMS-only account sets its first password this way).
   * Revokes every session afterwards.
   */
  async resetPasswordWithSms(rawPhone, code, newPassword) {
    const phone = normalizePhone(rawPhone);
    if (!phone) throw ApiError.badRequest("Invalid phone number");
    if (!newPassword || typeof newPassword !== "string" || newPassword.length < 8) {
      throw ApiError.badRequest("New password must be at least 8 characters");
    }
    const user = await store.findUserByPhone(phone);
    // Unknown number: same error as a wrong code (no enumeration)
    if (!user || user.deletedAt) throw ApiError.badRequest("Invalid verification code.");
    await otpService.verifyOtp(phone, code, SMS_RESET_PURPOSE);

    // One transaction: password, token_version + 1, refresh tokens, email reset links
    const passwordHash = await hashPassword(newPassword);
    await store.changePasswordAndRevokeSessions(user.id, passwordHash);
    closeUserSockets(user.id);
    return { userId: user.id };
  }

  /**
   * New access + refresh token pair for an already-verified user (used after a
   * password change so the current device stays signed in).
   */
  async issueSession(user) {
    const accessToken = signAccessToken({ id: user.id, role: user.role, tokenVersion: user.tokenVersion });
    const refreshToken = signRefreshToken({ id: user.id, tokenVersion: user.tokenVersion });
    await this._storeRefreshToken(user.id, refreshToken);
    return { accessToken, refreshToken };
  }

  // ─── Internal helpers ───

  _hashToken(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
  }

  async _storeRefreshToken(userId, token) {
    const tokenHash = this._hashToken(token);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await store.storeRefreshToken({ userId, tokenHash, expiresAt });
  }
}

module.exports = new AuthService();
