import { create } from "zustand";
import socket from "../api/socket";
import { useChatStore } from "./chatStore";
import { useAuthStore } from "./authStore";
import { startRingtone, startRingback, stopTones } from "../lib/callTones";
import { t, errorText } from "../i18n";

/**
 * One-to-one call state (translated voice call, step 1). Server events:
 * call:ringing / call:busy / call:error (caller), call:incoming (callee),
 * call:accepted, call:answered-elsewhere, call:ended, call:state (after rejoin).
 * Once accepted, the chat's live voice (subtitles + read-aloud) opens.
 *
 * call: { callId, chatId, role: "caller"|"callee", status: "outgoing"|"incoming"|"active",
 *         peer, clientRef, answeredAt, liveOpened }
 * ended: { reason, status, duration, peer, message } — shown briefly after a call
 */
let initialized = false;
let endedTimer = null;
const cancelOnRinging = new Set(); // clientRefs hung up before the server's call:ringing arrived

const newRef = () => `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const toast = (msg) => { if (typeof window !== "undefined" && window.__linguachat_toast) window.__linguachat_toast(msg, "error"); };

function peerOf(chatId) {
  const me = useAuthStore.getState().user?.id;
  const chat = useChatStore.getState().chats.find((c) => c.id === chatId);
  return chat?.members?.find((m) => m.userId !== me)?.user || null;
}

export const useCallStore = create((set, get) => {
  function finishLocal(info) {
    const { call } = get();
    stopTones();
    if (call?.liveOpened) useChatStore.getState().setLiveVoiceActive(false);
    clearTimeout(endedTimer);
    set({ call: null, ended: { ...info, peer: call?.peer || null, role: call?.role || null } });
    endedTimer = setTimeout(() => set({ ended: null }), 3500);
  }

  async function goActive(answeredAt) {
    const { call } = get();
    if (!call) return;
    stopTones();
    set({ call: { ...call, status: "active", answeredAt: answeredAt || Date.now(), liveOpened: true } });
    // The chat may not be loaded: it was hidden (now back in the list) or it is
    // archived (stays archived — load the archive so the chat view can open it).
    const known = () => {
      const s = useChatStore.getState();
      return s.chats.some((c) => c.id === call.chatId) || (s.archivedChats || []).some((c) => c.id === call.chatId);
    };
    try {
      if (!known()) await useChatStore.getState().fetchChats();
      if (!known()) await useChatStore.getState().fetchArchivedChats();
    } catch { /* the chat view shows what it can */ }
    if (get().call?.callId !== call.callId) return; // ended meanwhile
    const chat = useChatStore.getState();
    if (chat.activeChatId !== call.chatId) chat.setActiveChat(call.chatId);
    chat.setLiveVoiceActive(true);
  }

  return {
    call: null,
    ended: null,

    init() {
      if (initialized) return;
      initialized = true;

      socket.on("call:ringing", (p) => {
        if (cancelOnRinging.delete(p.clientRef)) { socket.send("call:end", { callId: p.callId }); return; }
        const { call } = get();
        if (!call || call.clientRef !== p.clientRef) return;
        set({ call: { ...call, callId: p.callId } });
      });
      socket.on("call:busy", (p) => {
        if (get().call?.clientRef === p.clientRef) finishLocal({ reason: "busy" });
      });
      socket.on("call:error", (p) => {
        const { call } = get();
        const mine = call && ((p.clientRef && p.clientRef === call.clientRef) || (p.callId && p.callId === call.callId));
        if (!mine) return;
        const message = errorText(p.code, t("call.failed"));
        if (call.status === "active") { toast(message); return; }
        finishLocal({ reason: "error", message });
      });
      socket.on("call:incoming", (p) => {
        if (get().call) return;
        clearTimeout(endedTimer);
        set({ ended: null, call: { callId: p.callId, chatId: p.chatId, role: "callee", status: "incoming", peer: p.caller } });
        startRingtone();
      });
      socket.on("call:accepted", (p) => {
        if (get().call?.callId === p.callId) goActive(p.answeredAt);
      });
      socket.on("call:answered-elsewhere", (p) => {
        if (get().call?.callId !== p.callId) return;
        stopTones();
        set({ call: null });
      });
      socket.on("call:ended", (p) => {
        if (get().call?.callId === p.callId) finishLocal({ reason: p.reason, status: p.status, duration: p.duration });
      });
      socket.on("call:state", (p) => {
        if (get().call?.callId === p.callId && p.status === "active") goActive(p.answeredAt);
      });
      // Reconnected mid-call: re-attach this device so the call is not dropped.
      socket.on("_connected", () => {
        const { call } = get();
        if (call?.callId && (call.status === "active" || call.status === "outgoing")) socket.send("call:rejoin", { callId: call.callId });
      });
    },

    startCall(chatId) {
      if (get().call) return;
      if (!socket.isConnected) { toast(t("call.noConnection")); return; }
      const clientRef = newRef();
      clearTimeout(endedTimer);
      set({ ended: null, call: { callId: null, chatId, role: "caller", status: "outgoing", peer: peerOf(chatId), clientRef } });
      socket.send("call:start", { chatId, clientRef });
      startRingback();
    },

    accept() {
      const { call } = get();
      if (!call || call.status !== "incoming") return;
      stopTones();
      socket.send("call:accept", { callId: call.callId });
    },

    decline() {
      const { call } = get();
      if (!call || call.status !== "incoming") return;
      socket.send("call:decline", { callId: call.callId });
      stopTones();
      set({ call: null });
    },

    hangup() {
      const { call } = get();
      if (!call) return;
      if (call.callId) socket.send("call:end", { callId: call.callId });
      else if (call.clientRef) cancelOnRinging.add(call.clientRef); // ack not here yet: cancel when it arrives
      finishLocal({ reason: call.status === "active" ? "hangup" : "cancelled", status: call.status === "active" ? "answered" : "missed",
        duration: call.answeredAt ? Math.round((Date.now() - call.answeredAt) / 1000) : 0 });
    },

    dismissEnded() { clearTimeout(endedTimer); set({ ended: null }); },
  };
});
