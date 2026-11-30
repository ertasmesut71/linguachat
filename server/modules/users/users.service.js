const store = require("../../db/store");
const ApiError = require("../../utils/ApiError");
const { comparePassword, hashPassword } = require("../../utils/hash");
const { revokeAllSessions } = require("../../utils/sessions");
const otpService = require("../../utils/otp");
const pubsub = require("../../utils/pubsub");
const billingService = require("../billing/billing.service");
const mediaService = require("../media/media.service");

// Shown everywhere in place of a deleted account's name.
const DELETED_USER_NAME = "Silinmiş kullanıcı";
const DELETE_OTP_PURPOSE = "delete_account";
const SET_PASSWORD_OTP_PURPOSE = "set_password";
// Avatars uploaded through /users/me/avatar are stored as /api/media/<fileId>
const OWN_MEDIA_URL = /^\/api\/media\/([A-Za-z0-9_-]+)$/;

class UsersService {
  /**
   * Account deletion, step 1 for passwordless (SMS-only) accounts: send a code
   * to the signed-in user's OWN phone. Accounts with a password confirm with it.
   */
  async requestDeleteOtp(userId) {
    const user = await this._loadWithPassword(userId);
    if (user.passwordHash) throw ApiError.badRequest("This account has a password. Confirm the deletion with your password.");
    if (!user.phoneNumber) throw ApiError.badRequest("No phone number on this account");
    const result = await otpService.requestOtp(user.phoneNumber, DELETE_OTP_PURPOSE);
    const { phone: _p, ...safe } = result; // the client already knows its own number
    return safe;
  }

  /**
   * Account deletion, step 2: re-authenticate, cancel Stripe, anonymize.
   * Password accounts need `password`; SMS-only accounts need `otpCode`.
   */
  async deleteAccount(userId, { password, otpCode }) {
    const user = await this._loadWithPassword(userId);

    if (user.passwordHash) {
      if (!password) throw ApiError.badRequest("Password is required to delete this account");
      const ok = await comparePassword(password, user.passwordHash);
      // 403, not 401: the session is valid, only the re-authentication failed
      // (a 401 would make the client try a token refresh).
      if (!ok) throw ApiError.forbidden("Incorrect password");
    } else {
      if (!otpCode) throw ApiError.badRequest("Verification code is required to delete this account");
      if (!user.phoneNumber) throw ApiError.badRequest("No phone number on this account");
      await otpService.verifyOtp(user.phoneNumber, otpCode, DELETE_OTP_PURPOSE);
    }

    // Before anything is changed: a failed cancellation (503) aborts the deletion.
    const billing = await billingService.cancelSubscriptionsForUser(userId);

    const result = await store.anonymizeUser(userId, { displayName: DELETED_USER_NAME });
    if (!result) throw ApiError.notFound("User");

    // Avatar file: best effort after commit (the DB no longer points to it).
    const match = OWN_MEDIA_URL.exec(result.avatarUrl || "");
    if (match) {
      for (const fileId of [match[1], `${match[1]}_thumb`]) {
        try { await mediaService.delete(fileId); } catch (err) {
          console.error(`[account-delete] avatar file ${fileId} not removed: ${err?.message || err}`);
        }
      }
    }

    // Close the user's open sockets on every instance; refresh everyone else's view.
    pubsub.publish("ws:force-logout", { userId, reason: "account_deleted" });
    pubsub.publish("ws:profile-updated", {
      userId, displayName: DELETED_USER_NAME, bio: "", avatarUrl: null, primaryLang: user.primaryLang, status: "offline", deletedAt: new Date().toISOString(),
    });

    return { deleted: true, transferredGroups: result.transferredGroups, subscriptionsCanceled: billing.canceled.length };
  }

  /**
   * Set password, step 1 for SMS-only accounts: code to the user's own phone.
   * Accounts that already have a password change it with the current one.
   */
  async requestSetPasswordOtp(userId) {
    const user = await this._loadWithPassword(userId);
    if (user.passwordHash) throw ApiError.badRequest("This account already has a password. Change it with your current password.");
    if (!user.phoneNumber) throw ApiError.badRequest("No phone number on this account");
    const result = await otpService.requestOtp(user.phoneNumber, SET_PASSWORD_OTP_PURPOSE);
    const { phone: _p, ...safe } = result;
    return safe;
  }

  /**
   * Set (SMS-only account: needs otpCode) or change (needs currentPassword) the
   * password. Every session is revoked — refresh tokens, older access tokens,
   * open sockets — and a fresh session is issued for the current device.
   * @returns {{ user, accessToken, refreshToken }}
   */
  async changePassword(userId, { currentPassword, otpCode, newPassword }) {
    const user = await this._loadWithPassword(userId);

    if (user.passwordHash) {
      if (!currentPassword) throw ApiError.badRequest("Current password is required");
      const ok = await comparePassword(currentPassword, user.passwordHash);
      if (!ok) throw ApiError.forbidden("Incorrect password"); // 403: session is valid, only re-auth failed
      if (await comparePassword(newPassword, user.passwordHash)) {
        throw ApiError.badRequest("New password must be different from the current one");
      }
    } else {
      if (!otpCode) throw ApiError.badRequest("Verification code is required to set a password");
      if (!user.phoneNumber) throw ApiError.badRequest("No phone number on this account");
      await otpService.verifyOtp(user.phoneNumber, otpCode, SET_PASSWORD_OTP_PURPOSE);
    }

    const updated = await store.updateUserPassword(userId, await hashPassword(newPassword));
    if (!updated) throw ApiError.internal("Could not update the password. Please try again.");
    await store.revokeUserPasswordResetTokens(userId);
    await revokeAllSessions(userId);

    const authService = require("../auth/auth.service");
    const fresh = await store.findUserById(userId);
    const { accessToken, refreshToken } = await authService.issueSession(fresh);
    return { user: fresh, accessToken, refreshToken };
  }

  async _loadWithPassword(userId) {
    const user = await store.findUserById(userId);
    if (!user || user.deletedAt) throw ApiError.notFound("User");
    const full = user.email
      ? await store.findUserByEmailWithPassword(user.email)
      : await store.findUserByPhoneWithPassword(user.phoneNumber);
    if (!full || full.id !== userId) throw ApiError.notFound("User");
    return full;
  }

  /**
   * Get a user's public profile.
   */
  async getProfile(userId) {
    const user = await store.findUserById(userId);
    if (!user) {
      throw ApiError.notFound("User");
    }
    return user;
  }

  /**
   * Update the authenticated user's profile.
   * Only allows updating safe fields.
   */
  async updateProfile(userId, data) {
    const allowedFields = [
      "displayName",
      "bio",
      "avatarUrl",
      "primaryLang",
    ];

    const updates = {};
    for (const field of allowedFields) {
      if (data[field] !== undefined) {
        updates[field] = data[field];
      }
    }

    if (Object.keys(updates).length === 0) {
      throw ApiError.badRequest("No valid fields to update");
    }

    const user = await store.updateUser(userId, updates);
    if (!user) {
      throw ApiError.notFound("User");
    }

    return user;
  }

  /**
   * Update the user's online status.
   */
  async updateStatus(userId, status) {
    const validStatuses = ["online", "away", "offline", "do_not_disturb"];
    if (!validStatuses.includes(status)) {
      throw ApiError.badRequest(`Invalid status. Must be one of: ${validStatuses.join(", ")}`);
    }

    const user = await store.updateUserStatus(userId, status);
    if (!user) {
      throw ApiError.notFound("User");
    }
    return user;
  }

  /**
   * List all users (for contact discovery).
   * Excludes the requesting user.
   */
  async listUsers(requesterId, { limit = 50, offset = 0 } = {}) {
    return store.listUsers({ excludeId: requesterId, limit, offset });
  }

  /**
   * Search users by name or email.
   */
  async searchUsers(requesterId, query) {
    if (!query || query.trim().length < 2) {
      throw ApiError.badRequest("Search query must be at least 2 characters");
    }
    return store.searchUsers(query, requesterId);
  }

  /**
   * Update language preference for the current user.
   */
  async updateLanguage(userId, primaryLang) {
    const user = await store.updateUser(userId, { primaryLang });
    if (!user) {
      throw ApiError.notFound("User");
    }
    return user;
  }
}

module.exports = new UsersService();
module.exports.DELETED_USER_NAME = DELETED_USER_NAME;
