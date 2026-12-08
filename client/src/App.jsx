import { useEffect, useState, useCallback } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { useAuthStore } from "./store/authStore";
import { useChatStore } from "./store/chatStore";
import LoginPage from "./pages/LoginPage";
import RegisterPage from "./pages/RegisterPage";
import ForgotPasswordPage from "./pages/ForgotPasswordPage";
import ResetPasswordPage from "./pages/ResetPasswordPage";
import QRLoginPage from "./pages/QRLoginPage";
import ScanQRPage from "./pages/ScanQRPage";
import ProfilePage from "./pages/ProfilePage";
import PaymentSuccess from "./pages/PaymentSuccess";
import PaymentCancel from "./pages/PaymentCancel";
import AppLayout from "./components/AppLayout";
import ProtectedRoute from "./components/ProtectedRoute";
import ErrorBoundary from "./components/ErrorBoundary";
import Spinner from "./components/ui/Spinner";
import KvkkPage from "./pages/KvkkPage";
import PricingPage from "./pages/PricingPage";
import TermsPage from "./pages/TermsPage";
import AdminPage from "./pages/AdminPage";
import TermsGate from "./components/TermsGate";
import { applyUserUiLang, useT } from "./i18n";
import api, { TERMS_REQUIRED_EVENT } from "./api/client";

function AppInner() {
  const t = useT();
  const { user, isLoading, initialize, waitingForConnection, retryNow } = useAuthStore();
  const { initSocket, disconnectSocket, fetchChats } = useChatStore();
  const [toast, setToast] = useState(null);

  useEffect(() => { initialize(); }, [initialize]);

  // Interface language: a TR | EN change made by hand on the sign-in pages wins and is
  // saved to the profile; otherwise the profile choice (null = device language).
  useEffect(() => {
    if (!user) return;
    const toSave = applyUserUiLang(user.uiLang);
    if (toSave) {
      api.patch("/users/me/profile", { uiLang: toSave })
        .then(() => useAuthStore.getState().setUser({ uiLang: toSave }))
        .catch(() => { /* stays on this device; can be set again in the profile */ });
    }
  }, [user?.id, user?.uiLang]);

  // Signed in but the current Terms of Use are not accepted yet: only the
  // acceptance screen (and the public pages); no chats or socket until accepted.
  const needsTerms = user?.termsRequired === true;

  // The server says the current terms are not accepted (403 TERMS_REQUIRED or
  // socket close 4005), e.g. the version changed while the app was open: show the
  // acceptance screen. The session stays open.
  useEffect(() => {
    const onTermsRequired = () => {
      if (useAuthStore.getState().user) useAuthStore.getState().setUser({ termsRequired: true });
    };
    window.addEventListener(TERMS_REQUIRED_EVENT, onTermsRequired);
    return () => window.removeEventListener(TERMS_REQUIRED_EVENT, onTermsRequired);
  }, []);

  useEffect(() => {
    if (user && !needsTerms) { initSocket(); fetchChats(); }
    else { disconnectSocket(); }
    return () => { disconnectSocket(); };
  }, [user?.id, needsTerms]);

  const showToast = useCallback((message, type = "error") => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => {
    window.__linguachat_toast = showToast;
    return () => { delete window.__linguachat_toast; };
  }, [showToast]);

  if (isLoading) {
    return (
      <div className="loading-page">
        <Spinner size="lg" />
        <span className="loading-text">{t("app.loading")}</span>
        {/* Server busy or unreachable for over 30 s: say so and offer a retry. */}
        {waitingForConnection && (
          <div className="loading-retry" style={{ textAlign: "center" }}>
            <p className="loading-text" style={{ marginBottom: 12 }}>{t("app.waitingForConnection")}</p>
            <button type="button" className="btn btn-primary" onClick={retryNow}>{t("common.tryAgain")}</button>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <Routes>
        <Route path="/login" element={user ? <Navigate to="/" replace /> : <LoginPage />} />
        <Route path="/register" element={user ? <Navigate to="/" replace /> : <RegisterPage />} />
        <Route path="/forgot-password" element={user ? <Navigate to="/" replace /> : <ForgotPasswordPage />} />
        <Route path="/reset-password" element={user ? <Navigate to="/" replace /> : <ResetPasswordPage />} />
        <Route path="/qr-login" element={user ? <Navigate to="/" replace /> : <QRLoginPage />} />
        {/* Signed out: ScanQRPage explains and offers sign-in (no silent redirect). */}
        <Route path="/scan" element={needsTerms ? <TermsGate /> : <ScanQRPage />} />
        <Route path="/profile" element={needsTerms ? <TermsGate /> : <ProtectedRoute><ProfilePage /></ProtectedRoute>} />
        <Route path="/admin" element={needsTerms ? <TermsGate /> : <ProtectedRoute>{user?.role === "admin" ? <AdminPage /> : <Navigate to="/" replace />}</ProtectedRoute>} />
        <Route path="/payment/success" element={<PaymentSuccess />} />
        <Route path="/payment/cancel" element={<PaymentCancel />} />
        <Route path="/kvkk" element={<KvkkPage />} />
        {/* Public: no sign-in needed. */}
        <Route path="/pricing" element={<PricingPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route path="/*" element={needsTerms ? <TermsGate /> : <ProtectedRoute><AppLayout /></ProtectedRoute>} />
      </Routes>
      {toast && (
        <div className={`toast toast-${toast.type}`} onClick={() => setToast(null)}>
          {toast.message}
        </div>
      )}
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppInner />
    </ErrorBoundary>
  );
}
