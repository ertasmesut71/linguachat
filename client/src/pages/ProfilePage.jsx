import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useAuthStore } from "../store/authStore";
import { useUserStore } from "../store/userStore";
import { useForm } from "../hooks/useForm";
import { getLanguage, getAvatarGradient, getInitials, USER_STATUSES } from "../lib/constants";
import LanguageSelect from "../components/ui/LanguageSelect";
import Avatar from "../components/ui/Avatar";
import Spinner from "../components/ui/Spinner";
import ImageViewer from "../components/ui/ImageViewer";
import UsageMeter from "../components/UsageMeter";
import { ArrowLeft, Check, Globe, Shield, Bell, Camera, Trash2 } from "lucide-react";
import { isPushSupported, getExistingSubscription, subscribeToPush, unsubscribeFromPush, fetchVapidPublicKey } from "../lib/push";
import api, { mediaUrl, clearTokens, setAccessToken } from "../api/client";
import socket from "../api/socket";
import { useT, setUiLang, splitSlot } from "../i18n";

export default function ProfilePage() {
  const t = useT();
  const navigate = useNavigate();
  const { user, setUser } = useAuthStore();
  const { updateProfile, updateLanguage, updateStatus } = useUserStore();
  const [saved, setSaved] = useState(false);
  const [statusLoading, setStatusLoading] = useState(false);

  // Interface language ("" = device language). Applies at once and is saved to the
  // profile on its own, separate from the Save button and from primaryLang.
  const handleUiLangChange = async (e) => {
    const uiLang = e.target.value || null;
    const previous = user?.uiLang ?? null;
    setUiLang(uiLang);
    setUser({ uiLang });
    try {
      await api.patch("/users/me/profile", { uiLang });
    } catch {
      setUiLang(previous); // the toast shows the error; go back to what is saved
      setUser({ uiLang: previous });
    }
  };

  // Avatar upload
  const avatarInputRef = useRef(null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [viewingAvatar, setViewingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState(null);

  // Billing: start Stripe Checkout (api client adds the Bearer token from localStorage)
  const [premiumLoading, setPremiumLoading] = useState(false);
  const [premiumError, setPremiumError] = useState(null);
  const handleGoPremium = async () => {
    setPremiumLoading(true);
    setPremiumError(null);
    try {
      const res = await api.post("/billing/create-checkout-session");
      const url = res?.data?.url;
      if (!url) throw new Error(t("profile.checkoutFailed"));
      window.location.href = url;
    } catch (err) {
      setPremiumError(err?.message || t("profile.checkoutFailed"));
      setPremiumLoading(false);
    }
  };

  const handleAvatarChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAvatarError(null);
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) {
      setAvatarError(t("profile.avatarType"));
      if (avatarInputRef.current) avatarInputRef.current.value = "";
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setAvatarError(t("profile.avatarSize"));
      if (avatarInputRef.current) avatarInputRef.current.value = "";
      return;
    }

    setAvatarUploading(true);
    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(",")[1]);
        reader.onerror = () => reject(new Error(t("profile.fileReadFailed")));
        reader.readAsDataURL(file);
      });
      const res = await api.post("/users/me/avatar", { data: base64, mimeType: file.type });
      setUser({ avatarUrl: res.data.avatarUrl });
    } catch (err) {
      console.error("Avatar upload failed:", err);
      setAvatarError(err?.message || t("profile.avatarFailed"));
    }
    setAvatarUploading(false);
    // Reset input so re-selecting the same file triggers onChange
    if (avatarInputRef.current) avatarInputRef.current.value = "";
  };

  // Set / change password. Accounts with a password confirm with the current
  // one; SMS-only accounts confirm with a code sent to their phone.
  const hasPassword = user?.hasPassword !== false;
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [pwCode, setPwCode] = useState("");
  const [pwCodeSent, setPwCodeSent] = useState(false);
  const [pwDevCode, setPwDevCode] = useState(null);
  const [pwLoading, setPwLoading] = useState(false);
  const [pwError, setPwError] = useState(null);
  const [pwDone, setPwDone] = useState(false);

  const handlePwSendCode = async () => {
    setPwError(null);
    setPwLoading(true);
    try {
      const res = await api.post("/users/me/password/otp");
      if (res.data?.dev?.code) setPwDevCode(res.data.dev.code);
      setPwCodeSent(true);
    } catch (err) {
      setPwError(err?.message || t("profile.codeSendFailed"));
    }
    setPwLoading(false);
  };

  const handlePwSubmit = async () => {
    setPwError(null);
    setPwDone(false);
    if (hasPassword && !pwCurrent) { setPwError(t("profile.enterCurrentPw")); return; }
    if (!hasPassword && pwCode.length !== 6) { setPwError(t("profile.enterCode")); return; }
    if (pwNew.length < 8) { setPwError(t("profile.pwMin")); return; }
    if (pwNew !== pwConfirm) { setPwError(t("profile.pwMismatch")); return; }
    setPwLoading(true);
    // The server closes every socket of this user (4002); this device reconnects
    // with the fresh token instead of signing out.
    socket.expectSessionRevoke(true);
    try {
      const res = await api.post("/users/me/password", hasPassword
        ? { currentPassword: pwCurrent, newPassword: pwNew }
        : { otpCode: pwCode, newPassword: pwNew });
      setAccessToken(res.data.accessToken);
      setUser({ hasPassword: true });
      setPwCurrent(""); setPwNew(""); setPwConfirm(""); setPwCode(""); setPwCodeSent(false); setPwDevCode(null);
      setPwDone(true);
      // Normally cleared on reconnect; don't keep it if the 4002 never comes.
      setTimeout(() => socket.expectSessionRevoke(false), 15000);
    } catch (err) {
      socket.expectSessionRevoke(false);
      setPwError(err?.message || t("profile.pwFailed"));
    }
    setPwLoading(false);
  };

  // Account deletion (KVKK): idle → warning → verify → (deleted, signed out)
  const [deleteStep, setDeleteStep] = useState("idle");
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteCode, setDeleteCode] = useState("");
  const [deleteDevCode, setDeleteDevCode] = useState(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState(null);
  const usesPassword = user?.hasPassword !== false;

  const resetDelete = () => {
    setDeleteStep("idle"); setDeletePassword(""); setDeleteCode(""); setDeleteDevCode(null); setDeleteError(null);
  };

  const handleDeleteContinue = async () => {
    setDeleteError(null);
    if (usesPassword) { setDeleteStep("verify"); return; }
    setDeleteLoading(true);
    try {
      const res = await api.post("/users/me/delete/otp");
      if (res.data?.dev?.code) setDeleteDevCode(res.data.dev.code);
      setDeleteStep("verify");
    } catch (err) {
      setDeleteError(err?.message || t("profile.codeSendFailed"));
    }
    setDeleteLoading(false);
  };

  const handleDeleteConfirm = async () => {
    setDeleteError(null);
    if (usesPassword && !deletePassword) { setDeleteError(t("profile.enterPw")); return; }
    if (!usesPassword && deleteCode.length !== 6) { setDeleteError(t("profile.enterCode")); return; }
    setDeleteLoading(true);
    try {
      await api.post("/users/me/delete", usesPassword
        ? { password: deletePassword, confirm: true }
        : { otpCode: deleteCode, confirm: true });
      clearTokens();
      useAuthStore.setState({ user: null, error: null });
      navigate("/login", { replace: true });
    } catch (err) {
      setDeleteError(err?.message || t("profile.deleteFailed"));
      setDeleteLoading(false);
    }
  };

  // E2 — Push notifications
  const [pushSupported, setPushSupported] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  const [pushServerReady, setPushServerReady] = useState(true); // assume yes until 503
  const [pushError, setPushError] = useState(null);

  useEffect(() => {
    if (!isPushSupported()) return;
    setPushSupported(true);
    // Check existing subscription
    getExistingSubscription().then((sub) => setPushEnabled(!!sub));
    // Check server VAPID
    fetchVapidPublicKey().then((key) => setPushServerReady(!!key));
  }, []);

  const {
    values,
    errors,
    isSubmitting,
    submitError,
    handleChange,
    handleBlur,
    handleSubmit,
    setValue,
  } = useForm({
    initialValues: {
      displayName: user?.displayName || "",
      bio: user?.bio || "",
      primaryLang: user?.primaryLang || "en",
    },
    validate: (vals) => {
      const errs = {};
      if (!vals.displayName.trim()) {
        errs.displayName = t("profile.nameRequired");
      } else if (vals.displayName.trim().length > 100) {
        errs.displayName = t("profile.maxChars", { max: 100 });
      }
      if (vals.bio && vals.bio.length > 500) {
        errs.bio = t("profile.maxChars", { max: 500 });
      }
      return errs;
    },
    onSubmit: async (vals) => {
      const profileUpdates = {
        displayName: vals.displayName.trim(),
        bio: vals.bio.trim(),
      };

      // Update profile fields
      const updatedUser = await updateProfile(profileUpdates);

      // Update language separately if changed
      if (vals.primaryLang !== user.primaryLang) {
        await updateLanguage(vals.primaryLang);
        updatedUser.primaryLang = vals.primaryLang;
      }

      // Sync auth store
      setUser(updatedUser);

      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    },
  });

  const handleStatusChange = async (newStatus) => {
    setStatusLoading(true);
    try {
      const updated = await updateStatus(newStatus);
      setUser({ status: updated.status });
    } catch {
      // toast handles error
    }
    setStatusLoading(false);
  };

  const currentLang = getLanguage(values.primaryLang);

  return (
    <div
      style={{
        // 100% of #root = the visible viewport (shrinks with the mobile URL bar and
        // the keyboard). 100vh is taller on Android and clipped the bottom of the page.
        height: "100%",
        background: "var(--bg-primary)",
        display: "flex",
        flexDirection: "column",
        paddingTop: "env(safe-area-inset-top, 0px)",
      }}
    >
      {/* Top bar */}
      <div
        style={{
          padding: "14px 24px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-secondary)",
          display: "flex",
          alignItems: "center",
          gap: 12,
        }}
      >
        <button
          className="icon-btn"
          onClick={() => navigate("/")}
          title={t("profile.backToChats")}
        >
          <ArrowLeft size={18} />
        </button>
        <h2 style={{ fontSize: 16, fontWeight: 600 }}>{t("profile.title")}</h2>
        <div style={{ flex: 1 }} />
        {saved && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              color: "var(--green)",
              fontSize: 13,
              fontWeight: 500,
              animation: "toastIn 0.3s ease",
            }}
          >
            <Check size={16} />
            {t("profile.saved")}
          </div>
        )}
      </div>

      {/* Content */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          display: "flex",
          justifyContent: "center",
          padding: "32px 24px",
          // keep the last section above the Android gesture/navigation bar
          paddingBottom: "calc(32px + env(safe-area-inset-bottom, 0px))",
        }}
      >
        <div style={{ width: "100%", maxWidth: 540 }}>
          {/* Avatar section */}
          <div className="profile-section">
            <div
              style={{ position: "relative", cursor: "pointer", display: "inline-block" }}
              onClick={() => avatarInputRef.current?.click()}
              title={t("profile.changePhoto")}
            >
              {user?.avatarUrl ? (
                <img
                  src={mediaUrl(user.avatarUrl)}
                  alt={t("profile.photo")}
                  style={{ width: 80, height: 80, borderRadius: "50%", objectFit: "cover", display: "block" }}
                />
              ) : (
                <div
                  className={`profile-avatar-large ${getAvatarGradient(user?.id)}`}
                >
                  {getInitials(values.displayName || user?.displayName)}
                </div>
              )}
              <div style={{
                position: "absolute", bottom: 0, right: 0,
                width: 28, height: 28, borderRadius: "50%",
                background: "var(--accent)", border: "2px solid var(--bg-primary)",
                display: "flex", alignItems: "center", justifyContent: "center",
              }}>
                {avatarUploading ? <Spinner size="xs" /> : <Camera size={13} color="white" />}
              </div>
            </div>
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              onChange={handleAvatarChange}
              style={{ display: "none" }}
            />
            {user?.avatarUrl && (
              <button type="button" onClick={() => setViewingAvatar(true)}
                style={{ marginTop: 6, background: "none", border: "none", color: "var(--accent)", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>
                {t("profile.view")}
              </button>
            )}
            {viewingAvatar && user?.avatarUrl && (
              <ImageViewer src={mediaUrl(user.avatarUrl)} alt={t("profile.photo")} onClose={() => setViewingAvatar(false)} />
            )}
            <div className="profile-name">
              {values.displayName || user?.displayName}
            </div>
            <div className="profile-email">{user?.email}</div>
            {avatarError && (
              <div role="alert" style={{ marginTop: 8, fontSize: 12, color: "var(--red)", maxWidth: 320, textAlign: "center" }}>
                {avatarError}
              </div>
            )}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                marginTop: 8,
                fontSize: 13,
                color: "var(--text-secondary)",
              }}
            >
              <Globe size={14} />
              {currentLang.flag} {t.langName(currentLang.code)}
            </div>
          </div>

          {/* Profile form */}
          <form onSubmit={handleSubmit}>
            {submitError && (
              <div
                style={{
                  padding: "10px 14px",
                  background: "var(--red-soft)",
                  border: "1px solid var(--red)",
                  borderRadius: "var(--radius-md)",
                  color: "var(--red)",
                  fontSize: 13,
                  marginBottom: 20,
                }}
              >
                {submitError}
              </div>
            )}

            {/* Display Name */}
            <div className="form-group">
              <label className="form-label" htmlFor="displayName">
                {t("profile.displayName")}
              </label>
              <input
                id="displayName"
                name="displayName"
                type="text"
                className="form-input"
                placeholder={t("profile.displayNamePlaceholder")}
                value={values.displayName}
                onChange={handleChange}
                onBlur={handleBlur}
                autoComplete="name"
              />
              {errors.displayName && (
                <div className="form-error">{errors.displayName}</div>
              )}
            </div>

            {/* Bio */}
            <div className="form-group">
              <label className="form-label" htmlFor="bio">
                {t("profile.bio")}
              </label>
              <textarea
                id="bio"
                name="bio"
                className="form-input"
                placeholder={t("profile.bioPlaceholder")}
                value={values.bio}
                onChange={handleChange}
                onBlur={handleBlur}
                rows={3}
                style={{ resize: "vertical", minHeight: 72 }}
              />
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  marginTop: 4,
                }}
              >
                {errors.bio ? (
                  <div className="form-error">{errors.bio}</div>
                ) : (
                  <span />
                )}
                <span
                  style={{
                    fontSize: 11,
                    color:
                      values.bio.length > 450
                        ? "var(--red)"
                        : "var(--text-tertiary)",
                  }}
                >
                  {values.bio.length}/500
                </span>
              </div>
            </div>

            {/* Language */}
            <div className="form-group">
              <label className="form-label" htmlFor="primaryLang">
                {t("profile.primaryLang")}
              </label>
              <LanguageSelect
                value={values.primaryLang}
                onChange={(e) => setValue("primaryLang", e.target.value)}
                name="primaryLang"
              />
              <div
                style={{
                  fontSize: 11,
                  color: "var(--text-tertiary)",
                  marginTop: 4,
                }}
              >
                {t("profile.primaryLangHint")}
              </div>
            </div>

            {/* Interface language (i18n) — separate from the translation language above */}
            <div className="form-group">
              <label className="form-label" htmlFor="uiLang">
                {t("profile.uiLang")}
              </label>
              <select
                id="uiLang"
                className="form-input"
                value={user?.uiLang || ""}
                onChange={handleUiLangChange}
              >
                <option value="">{t("profile.uiLangDevice")}</option>
                <option value="tr">Türkçe</option>
                <option value="en">English</option>
              </select>
              <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 4 }}>
                {t("profile.uiLangHint")}
              </div>
            </div>

            {/* Save button — placed prominently after core profile fields */}
            <button
              type="submit"
              className="btn btn-primary btn-block btn-lg"
              disabled={isSubmitting}
              style={{ marginTop: 8, marginBottom: 16 }}
            >
              {isSubmitting ? (
                <>
                  <Spinner size="sm" /> {t("forgot.saving")}
                </>
              ) : (
                t("profile.saveChanges")
              )}
            </button>

            {/* Online Status */}
            <div className="form-group">
              <label className="form-label">{t("profile.onlineStatus")}</label>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 8,
                }}
              >
                {Object.entries(USER_STATUSES).map(([key, config]) => {
                  const isActive = user?.status === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleStatusChange(key)}
                      disabled={statusLoading}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "10px 14px",
                        background: isActive
                          ? "var(--accent-soft)"
                          : "var(--bg-tertiary)",
                        border: `1px solid ${
                          isActive ? "var(--accent)" : "var(--border)"
                        }`,
                        borderRadius: "var(--radius-md)",
                        color: isActive
                          ? "var(--accent)"
                          : "var(--text-secondary)",
                        fontSize: 13,
                        fontWeight: isActive ? 600 : 400,
                        cursor: "pointer",
                        fontFamily: "var(--font-sans)",
                        transition: "all var(--duration) var(--ease)",
                      }}
                    >
                      <div
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          background: config.color,
                          flexShrink: 0,
                        }}
                      />
                      {t(`status.${key}`)}
                    </button>
                  );
                })}
              </div>
            </div>

          </form>

          {/* E2 — Push Notifications */}
          {pushSupported && (
            <div
              style={{
                marginTop: 24,
                padding: "16px",
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-md)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--text-secondary)",
                  textTransform: "uppercase",
                  letterSpacing: "0.8px",
                  marginBottom: 12,
                }}
              >
                <Bell size={14} />
                {t("profile.push")}
              </div>

              {!pushServerReady ? (
                <div style={{ fontSize: 13, color: "var(--text-tertiary)", lineHeight: 1.5 }}>
                  {t("profile.pushUnavailable")}
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 500 }}>
                        {pushEnabled ? t("profile.pushOn") : t("profile.pushOff")}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 2 }}>
                        {pushEnabled
                          ? t("profile.pushOnHint")
                          : t("profile.pushOffHint")}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={pushLoading}
                      onClick={async () => {
                        setPushLoading(true);
                        setPushError(null);
                        try {
                          if (pushEnabled) {
                            const result = await unsubscribeFromPush();
                            if (result.ok) setPushEnabled(false);
                            else setPushError(result.reason);
                          } else {
                            const result = await subscribeToPush();
                            if (result.ok) setPushEnabled(true);
                            else setPushError(result.reason);
                          }
                        } catch (err) {
                          setPushError(err?.message || t("common.error"));
                        }
                        setPushLoading(false);
                      }}
                      style={{
                        padding: "8px 16px",
                        borderRadius: "var(--radius-md)",
                        border: "1px solid var(--border)",
                        background: pushEnabled ? "var(--red-soft)" : "var(--accent-soft)",
                        color: pushEnabled ? "var(--red)" : "var(--accent)",
                        fontSize: 13,
                        fontWeight: 600,
                        cursor: "pointer",
                        fontFamily: "var(--font-sans)",
                        minWidth: 90,
                      }}
                    >
                      {pushLoading ? "…" : pushEnabled ? t("profile.disable") : t("profile.enable")}
                    </button>
                  </div>
                  {pushError && (
                    <div style={{ marginTop: 8, fontSize: 12, color: "var(--red)" }}>
                      {pushError}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Remaining allowances (today + this month) */}
          <UsageMeter />

          {/* Plus (Stripe billing) */}
          <div
            style={{
              marginTop: 32,
              padding: "16px",
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-md)",
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: 12 }}>
              Plus
            </div>
            {user?.subscriptionStatus === "active" ? (
              <div style={{ fontSize: 13, color: "var(--green)" }}>{t("profile.plusActive")}</div>
            ) : (
              <>
                <button className="btn btn-primary" onClick={handleGoPremium} disabled={premiumLoading}>
                  {premiumLoading ? <Spinner size="sm" /> : t("plus.upgrade")}
                </button>
                {premiumError && (
                  <div style={{ marginTop: 8, fontSize: 12, color: "var(--red)" }}>{premiumError}</div>
                )}
              </>
            )}
          </div>

          {/* Account info */}
          <div
            style={{
              marginTop: 32,
              padding: "16px",
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-md)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 12,
                fontWeight: 600,
                color: "var(--text-secondary)",
                textTransform: "uppercase",
                letterSpacing: "0.8px",
                marginBottom: 12,
              }}
            >
              <Shield size={14} />
              {t("profile.account")}
            </div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: 13,
                padding: "8px 0",
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              <span style={{ color: "var(--text-tertiary)" }}>{t("profile.email")}</span>
              <span>{user?.email}</span>
            </div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: 13,
                padding: "8px 0",
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              <span style={{ color: "var(--text-tertiary)" }}>{t("profile.role")}</span>
              <span>
                {user?.role === "admin" ? t("profile.roleAdmin") : t("profile.roleUser")}
              </span>
            </div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: 13,
                padding: "8px 0",
              }}
            >
              <span style={{ color: "var(--text-tertiary)" }}>
                {t("profile.memberSince")}
              </span>
              <span>
                {user?.createdAt
                  ? new Date(user.createdAt).toLocaleDateString(t.locale, {
                      year: "numeric",
                      month: "long",
                      day: "numeric",
                    })
                  : "—"}
              </span>
            </div>
          </div>

          {/* Set / change password */}
          <div
            style={{
              marginTop: 32,
              padding: "16px",
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-md)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: 12 }}>
              <Shield size={14} />
              {hasPassword ? t("profile.changePwTitle") : t("profile.setPwTitle")}
            </div>

            {!hasPassword && (
              <div style={{ fontSize: 12, color: "var(--text-tertiary)", marginBottom: 12, lineHeight: 1.5 }}>
                {t("profile.smsAccountHint")}
              </div>
            )}

            {hasPassword ? (
              <div className="form-group">
                <label className="form-label" htmlFor="pw-current">{t("profile.currentPw")}</label>
                <input id="pw-current" type="password" className="form-input" autoComplete="current-password"
                  value={pwCurrent} onChange={(e) => setPwCurrent(e.target.value)} />
              </div>
            ) : !pwCodeSent ? (
              <button type="button" className="btn" onClick={handlePwSendCode} disabled={pwLoading} style={{ marginBottom: 12 }}>
                {pwLoading ? <Spinner size="sm" /> : t("profile.sendCode")}
              </button>
            ) : (
              <div className="form-group">
                <label className="form-label" htmlFor="pw-code">{t("profile.codeLabel")}</label>
                <input id="pw-code" type="text" inputMode="numeric" maxLength={6} className="form-input" autoComplete="one-time-code"
                  value={pwCode} onChange={(e) => setPwCode(e.target.value.replace(/\D/g, ""))} />
                {pwDevCode && (
                  <div style={{ marginTop: 6, fontSize: 11, color: "var(--text-tertiary)" }}>{t("profile.devCode", { code: pwDevCode })}</div>
                )}
              </div>
            )}

            {(hasPassword || pwCodeSent) && (
              <>
                <div className="form-group">
                  <label className="form-label" htmlFor="pw-new">{t("profile.newPw")}</label>
                  <input id="pw-new" type="password" className="form-input" autoComplete="new-password"
                    value={pwNew} onChange={(e) => setPwNew(e.target.value)} />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="pw-confirm">{t("profile.newPwAgain")}</label>
                  <input id="pw-confirm" type="password" className="form-input" autoComplete="new-password"
                    value={pwConfirm} onChange={(e) => setPwConfirm(e.target.value)} />
                </div>
                <button type="button" className="btn btn-primary" onClick={handlePwSubmit} disabled={pwLoading}>
                  {pwLoading ? <Spinner size="sm" /> : hasPassword ? t("profile.changePw") : t("profile.setPw")}
                </button>
              </>
            )}

            {pwError && <div role="alert" style={{ marginTop: 8, fontSize: 12, color: "var(--red)" }}>{pwError}</div>}
            {pwDone && (
              <div style={{ marginTop: 8, fontSize: 12, color: "var(--green)" }}>
                {t("profile.pwDone")}
              </div>
            )}
          </div>

          {/* Account deletion (KVKK) */}
          <div
            style={{
              marginTop: 32,
              marginBottom: 32,
              padding: "16px",
              background: "var(--surface)",
              border: "1px solid var(--red)",
              borderRadius: "var(--radius-md)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, fontWeight: 600, color: "var(--red)", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: 12 }}>
              <Trash2 size={14} />
              {t("profile.deleteTitle")}
            </div>

            {deleteStep === "idle" && (
              <button type="button" className="btn" onClick={() => setDeleteStep("warning")}
                style={{ background: "var(--red-soft)", color: "var(--red)", border: "1px solid var(--red)" }}>
                {t("profile.deleteMine")}
              </button>
            )}

            {deleteStep === "warning" && (
              <div style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.6 }}>
                <ul style={{ margin: "0 0 12px 18px", padding: 0 }}>
                  <li>{t("profile.deleteInfo1")}</li>
                  <li>{splitSlot(t("profile.deleteInfo2"), "name")[0]}<strong>{t("profile.deletedUser")}</strong>{splitSlot(t("profile.deleteInfo2"), "name")[1]}</li>
                  <li>{t("profile.deleteInfo3")}</li>
                  <li><strong>{t("profile.deleteInfo4")}</strong></li>
                </ul>
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className="btn" onClick={resetDelete} disabled={deleteLoading}>{t("voice.discard")}</button>
                  <button type="button" className="btn" onClick={handleDeleteContinue} disabled={deleteLoading}
                    style={{ background: "var(--red)", color: "white", border: "1px solid var(--red)" }}>
                    {deleteLoading ? <Spinner size="sm" /> : t("profile.continue")}
                  </button>
                </div>
              </div>
            )}

            {deleteStep === "verify" && (
              <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                {usesPassword ? (
                  <>
                    <label className="form-label" htmlFor="delete-password">{t("profile.confirmWithPw")}</label>
                    <input id="delete-password" type="password" className="form-input" autoComplete="current-password"
                      value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} />
                  </>
                ) : (
                  <>
                    <label className="form-label" htmlFor="delete-code">{t("profile.codeLabel")}</label>
                    <input id="delete-code" type="text" inputMode="numeric" maxLength={6} className="form-input" autoComplete="one-time-code"
                      value={deleteCode} onChange={(e) => setDeleteCode(e.target.value.replace(/\D/g, ""))} />
                    {deleteDevCode && (
                      <div style={{ marginTop: 6, fontSize: 11, color: "var(--text-tertiary)" }}>{t("profile.devCode", { code: deleteDevCode })}</div>
                    )}
                  </>
                )}
                <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                  <button type="button" className="btn" onClick={resetDelete} disabled={deleteLoading}>{t("voice.discard")}</button>
                  <button type="button" className="btn" onClick={handleDeleteConfirm} disabled={deleteLoading}
                    style={{ background: "var(--red)", color: "white", border: "1px solid var(--red)" }}>
                    {deleteLoading ? <Spinner size="sm" /> : t("profile.deleteForever")}
                  </button>
                </div>
              </div>
            )}

            {deleteError && (
              <div role="alert" style={{ marginTop: 8, fontSize: 12, color: "var(--red)" }}>{deleteError}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
