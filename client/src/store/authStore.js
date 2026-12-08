import { create } from "zustand";
import api, { setAccessToken, clearTokens, getAccessToken } from "../api/client";
import { t } from "../i18n";

// Waits between /auth/me retries after a temporary error (the last one repeats).
const RETRY_DELAYS_MS = [2000, 5000, 10000, 15000];
// Waiting longer than this: the loading screen shows a note and a "Try again" button.
const SLOW_NOTICE_MS = 30000;
// Ends the current wait early ("Try again").
let wakeUp = null;

export const useAuthStore = create((set, get) => ({
  user: null,
  isLoading: true,
  error: null,
  waitingForConnection: false,

  /**
   * Initialize auth state on app mount.
   * Checks if an existing access token is valid by calling /auth/me.
   */
  initialize: async () => {
    const startedAt = Date.now();
    for (let attempt = 0; ; attempt++) {
      const token = getAccessToken();
      if (!token) {
        set({ isLoading: false, user: null, waitingForConnection: false });
        return;
      }

      try {
        const data = await api.get("/auth/me");
        set({ user: data.data.user, isLoading: false, error: null, waitingForConnection: false });
        return;
      } catch (err) {
        // The server answers 401 only when the session is really over: missing,
        // invalid or expired token, deleted account, revoked session (token_version).
        if (err?.status === 401) {
          clearTokens();
          set({ user: null, isLoading: false, error: null, waitingForConnection: false });
          return;
        }
        // 429, 5xx, network error: temporary. Keep the tokens and try again shortly.
        if (Date.now() - startedAt >= SLOW_NOTICE_MS) set({ waitingForConnection: true });
        const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
        await new Promise((resolve) => { wakeUp = resolve; setTimeout(resolve, delay); });
        wakeUp = null;
      }
    }
  },

  /** "Try again" on the loading screen: skip the rest of the current wait. */
  retryNow: () => { if (wakeUp) wakeUp(); },

  /**
   * Register a new account.
   */
  register: async ({ email, phoneNumber, password, displayName, primaryLang, kvkkAccepted, termsAccepted, ageConfirmed }) => {
    set({ error: null });
    try {
      const data = await api.post("/auth/register", {
        email: email || undefined,
        phoneNumber: phoneNumber || undefined,
        password,
        displayName,
        primaryLang,
        kvkkAccepted: kvkkAccepted === true,
        termsAccepted: termsAccepted === true,
        ageConfirmed: ageConfirmed === true,
      });
      setAccessToken(data.data.accessToken);
      set({ user: data.data.user, error: null });
      return data.data.user;
    } catch (err) {
      const message = err?.details
        ? err.details.map((d) => d.message).join(", ")
        : err.message || t("auth.registerFailed");
      set({ error: message });
      throw err;
    }
  },

  /**
   * Log in with email + password.
   */
  login: async ({ identifier, email, password }) => {
    set({ error: null });
    try {
      const data = await api.post("/auth/login", { identifier: identifier || email, password });
      setAccessToken(data.data.accessToken);
      set({ user: data.data.user, error: null });
      return data.data.user;
    } catch (err) {
      const message = err.message || t("auth.loginFailed");
      set({ error: message });
      throw err;
    }
  },

  /**
   * Log out — clear tokens and reset state.
   */
  logout: async () => {
    try {
      await api.post("/auth/logout");
    } catch {
      // Continue logout even if API call fails
    }
    clearTokens();
    set({ user: null, error: null });
  },

  /**
   * Update the locally cached user object after profile edits.
   * Does NOT call the API — call userStore.updateProfile() first.
   */
  setUser: (userData) => {
    set((state) => ({
      user: state.user ? { ...state.user, ...userData } : null,
    }));
  },

  /**
   * Clear error state.
   */
  clearError: () => set({ error: null }),
}));
