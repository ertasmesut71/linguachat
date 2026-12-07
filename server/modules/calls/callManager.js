const store = require("../../db/store");
const pushService = require("../../utils/push");
const { publicUser } = require("../../utils/publicUser");
const { pushLang, pushText } = require("../../utils/pushText");

/**
 * One-to-one call signalling (translated voice call, step 1):
 * ringing → accepted / declined / missed, then hang-up.
 *
 *   call:start {chatId, clientRef?}  caller  → call:ringing (to that socket) + call:incoming (all callee devices)
 *   call:accept {callId}             callee  → call:accepted (caller + accepting socket), call:answered-elsewhere (callee's other devices)
 *   call:decline {callId}            callee  → call:ended {reason: "declined"}
 *   call:end {callId}                either  → ringing: caller cancels (missed) / callee declines; active: hang-up
 *   call:rejoin {callId}             either  → re-attach a reconnected socket within the grace period
 *
 * Every finished call is written to `calls` and leaves a system message in the
 * chat ("📞 Cevapsız arama", "📞 Sesli arama · 2:15", "📞 Reddedilen arama").
 * Missed calls also send a push. State lives in memory: fine for the single
 * Render instance; with several instances it has to move to Redis.
 */
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const RING_TIMEOUT_MS = num(process.env.CALL_RING_TIMEOUT_MS, 30_000);
const RECONNECT_GRACE_MS = num(process.env.CALL_RECONNECT_GRACE_MS, 10_000);
const START_LIMIT = 5;            // call:start per user …
const START_WINDOW_MS = 60_000;   // … per minute
const RESERVED = Symbol("reserved");

function fmtDuration(sec) {
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function callText(status, duration) {
  if (status === "answered") return `📞 Sesli arama · ${fmtDuration(duration)}`;
  if (status === "declined") return "📞 Reddedilen arama";
  return "📞 Cevapsız arama";
}

function createCallManager({ sendToSocket, sendToUser, sendToUserExcept }) {
  const calls = new Map();       // callId → state
  const userCall = new Map();    // userId → callId (or RESERVED while a call is being created)
  const recentStarts = new Map(); // userId → [timestamps]

  const fail = (ws, code, error, extra = {}) => sendToSocket(ws, "call:error", { code, error, ...extra });
  const later = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; };

  function rateLimited(userId) {
    const now = Date.now();
    const list = (recentStarts.get(userId) || []).filter((t) => now - t < START_WINDOW_MS);
    if (list.length >= START_LIMIT) { recentStarts.set(userId, list); return true; }
    list.push(now);
    recentStarts.set(userId, list);
    return false;
  }

  // textKey: "missedCall" | "incomingCall", in the recipient's interface language.
  function sendPush(userId, chatId, textKey, body) {
    Promise.resolve(store.findUserById(userId)).catch(() => null)
      .then((user) => pushService.sendPushToUser(userId, { type: "call", chatId, title: pushText(pushLang(user), textKey), body, url: `/chats/${chatId}` }))
      .catch(() => {});
  }

  async function postCallMessage(s, status, reason, duration) {
    try {
      for (const uid of [s.callerId, s.calleeId]) {
        try { await store.unhideChatForUser(s.chatId, uid); } catch (_) {}
      }
      const message = await store.createMessage({
        chatId: s.chatId, senderId: s.callerId, type: "system",
        content: callText(status, duration),
        metadata: { call: { id: s.id, type: s.type, status, reason, duration, callerId: s.callerId, calleeId: s.calleeId } },
      });
      const full = { ...message, sender: s.callerPublic };
      for (const uid of [s.callerId, s.calleeId]) {
        sendToUser(uid, "chat:updated", { chatId: s.chatId });
        sendToUser(uid, "message:new", { message: full });
      }
    } catch (err) {
      console.error("[calls] could not post call message:", err?.message || err);
    }
  }

  function release(s) {
    clearTimeout(s.ringTimer);
    for (const t of Object.values(s.graceTimers)) clearTimeout(t);
    calls.delete(s.id);
    for (const uid of [s.callerId, s.calleeId]) if (userCall.get(uid) === s.id) userCall.delete(uid);
  }

  async function finish(s, status, reason) {
    if (s.finished) return;
    s.finished = true;
    release(s);
    const endedAt = Date.now();
    const duration = s.answeredAt ? Math.max(0, Math.round((endedAt - s.answeredAt) / 1000)) : 0;
    try {
      await store.updateCall(s.id, { status, endReason: reason, endedAt: new Date(endedAt) });
    } catch (err) {
      console.error("[calls] could not update call:", err?.message || err);
    }
    const payload = { callId: s.id, chatId: s.chatId, status, reason, duration };
    sendToUser(s.callerId, "call:ended", payload);
    sendToUser(s.calleeId, "call:ended", payload);
    await postCallMessage(s, status, reason, duration);
    if (status === "missed" && !s.calleeMuted) sendPush(s.calleeId, s.chatId, "missedCall", s.callerName);
  }

  async function start(ws, callerId, payload = {}) {
    const { chatId, clientRef } = payload;
    const type = "voice";
    if (rateLimited(callerId)) return fail(ws, "RATE_LIMITED", "Too many calls, try again in a minute", { clientRef });
    if (!chatId) return fail(ws, "BAD_REQUEST", "chatId required", { clientRef });

    const chat = await store.findChatById(chatId);
    if (!chat) return fail(ws, "NOT_FOUND", "Chat not found", { clientRef });
    if (!(await store.findChatMember(chatId, callerId))) return fail(ws, "FORBIDDEN", "Not a member", { clientRef });
    if (chat.type !== "direct") return fail(ws, "NOT_DIRECT", "Calls are only available in one-to-one chats", { clientRef });

    const members = await store.getChatMembers(chatId);
    const callee = members.find((m) => m.userId !== callerId);
    if (!callee) return fail(ws, "NOT_FOUND", "Nobody to call", { clientRef });
    if (callee.user?.deletedAt) return fail(ws, "USER_DELETED", "This account has been deleted", { clientRef });
    if (await store.isBlockedEitherWay(callerId, callee.userId)) return fail(ws, "USER_BLOCKED", "Cannot call — blocked relationship", { clientRef });
    const caller = await store.findUserById(callerId);
    const callerPublic = publicUser(caller);
    const base = {
      chatId, callerId, calleeId: callee.userId, type,
      callerPublic, callerName: caller?.displayName || "Interlisan", calleeMuted: !!callee.muted,
    };

    // Check-and-reserve with no await in between, so two starts cannot race.
    if (userCall.has(callerId)) return fail(ws, "ALREADY_IN_CALL", "You are already in a call", { clientRef });
    if (userCall.has(callee.userId)) {
      sendToSocket(ws, "call:busy", { chatId, clientRef });
      try {
        const row = await store.createCall({ chatId, callerId, calleeId: callee.userId, type, status: "missed" });
        const s = { ...base, id: row.id, graceTimers: {}, finished: true };
        await store.updateCall(row.id, { endReason: "busy", endedAt: new Date() });
        await postCallMessage(s, "missed", "busy", 0);
        if (!base.calleeMuted) sendPush(callee.userId, chatId, "missedCall", base.callerName);
      } catch (err) {
        console.error("[calls] could not record busy call:", err?.message || err);
      }
      return;
    }
    userCall.set(callerId, RESERVED);
    userCall.set(callee.userId, RESERVED);

    let row;
    try {
      row = await store.createCall({ chatId, callerId, calleeId: callee.userId, type, status: "ringing" });
    } catch (err) {
      userCall.delete(callerId);
      userCall.delete(callee.userId);
      console.error("[calls] could not create call:", err?.message || err);
      return fail(ws, "INTERNAL", "Could not start the call", { clientRef });
    }

    const s = {
      ...base, id: row.id, status: "ringing", startedAt: Date.now(), answeredAt: null,
      callerWs: ws, calleeWs: null, graceTimers: {}, finished: false,
    };
    calls.set(s.id, s);
    userCall.set(callerId, s.id);
    userCall.set(callee.userId, s.id);
    s.ringTimer = later(() => { finish(s, "missed", "no_answer"); }, RING_TIMEOUT_MS);

    // Like a new message: an incoming call brings a hidden chat back to the callee's
    // list. An archived chat stays archived; the call still rings and the client
    // opens it from the archive on accept.
    try { await store.unhideChatForUser(chatId, callee.userId); } catch (_) {}
    sendToUser(callee.userId, "chat:updated", { chatId });

    sendToSocket(ws, "call:ringing", { callId: s.id, chatId, clientRef, callee: callee.user || null, ringTimeoutMs: RING_TIMEOUT_MS });
    sendToUser(callee.userId, "call:incoming", { callId: s.id, chatId, type, caller: callerPublic, ringTimeoutMs: RING_TIMEOUT_MS });
    if (!base.calleeMuted) sendPush(callee.userId, chatId, "incomingCall", base.callerName);
  }

  function lookup(ws, userId, callId) {
    const s = callId ? calls.get(callId) : null;
    if (!s || (s.callerId !== userId && s.calleeId !== userId)) { fail(ws, "NOT_FOUND", "Call not found", { callId }); return null; }
    return s;
  }

  async function accept(ws, userId, { callId } = {}) {
    const s = lookup(ws, userId, callId);
    if (!s) return;
    if (s.calleeId !== userId || s.status !== "ringing") return fail(ws, "NOT_RINGING", "This call cannot be accepted", { callId });
    clearTimeout(s.ringTimer);
    s.status = "active";
    s.answeredAt = Date.now();
    s.calleeWs = ws;
    try {
      await store.updateCall(s.id, { status: "answered", answeredAt: new Date(s.answeredAt) });
    } catch (err) {
      console.error("[calls] could not update call:", err?.message || err);
    }
    const payload = { callId: s.id, chatId: s.chatId, answeredAt: s.answeredAt };
    sendToSocket(ws, "call:accepted", payload);
    sendToUserExcept(s.calleeId, ws, "call:answered-elsewhere", { callId: s.id, chatId: s.chatId });
    sendToUser(s.callerId, "call:accepted", payload);
  }

  async function decline(ws, userId, { callId } = {}) {
    const s = lookup(ws, userId, callId);
    if (!s) return;
    if (s.calleeId !== userId || s.status !== "ringing") return fail(ws, "NOT_RINGING", "This call cannot be declined", { callId });
    await finish(s, "declined", "declined");
  }

  async function end(ws, userId, { callId } = {}) {
    const s = lookup(ws, userId, callId);
    if (!s) return;
    if (s.status === "ringing") {
      if (userId === s.callerId) return finish(s, "missed", "cancelled");
      return finish(s, "declined", "declined");
    }
    await finish(s, "answered", "hangup");
  }

  function rejoin(ws, userId, { callId } = {}) {
    const s = lookup(ws, userId, callId);
    if (!s) return;
    const role = userId === s.callerId ? "caller" : "callee";
    if (role === "caller") s.callerWs = ws;
    else if (s.status === "active") s.calleeWs = ws;
    clearTimeout(s.graceTimers[role]);
    delete s.graceTimers[role];
    sendToSocket(ws, "call:state", {
      callId: s.id, chatId: s.chatId, status: s.status, role, answeredAt: s.answeredAt,
      peer: role === "caller" ? null : s.callerPublic,
    });
  }

  /**
   * A device connected while the user's call is still ringing (typically opened
   * from the incoming-call push): ring on it too.
   */
  function socketOpened(ws, userId) {
    const callId = userCall.get(userId);
    const s = callId && calls.get(callId);
    if (!s || s.calleeId !== userId || s.status !== "ringing") return;
    const left = Math.max(0, RING_TIMEOUT_MS - (Date.now() - s.startedAt));
    sendToSocket(ws, "call:incoming", { callId: s.id, chatId: s.chatId, type: s.type, caller: s.callerPublic, ringTimeoutMs: left });
  }

  /** A socket closed: give the participant a short grace period to reconnect. */
  function socketClosed(ws, userId) {
    const callId = userCall.get(userId);
    const s = callId && calls.get(callId);
    if (!s) return;
    const role = s.callerWs === ws ? "caller" : s.calleeWs === ws ? "callee" : null;
    if (!role) return; // a callee device that was only ringing: other devices / push still ring
    clearTimeout(s.graceTimers[role]);
    s.graceTimers[role] = later(() => {
      const stillGone = role === "caller" ? s.callerWs === ws : s.calleeWs === ws;
      if (!stillGone || s.finished) return;
      if (s.status === "ringing") finish(s, "missed", "disconnected");
      else finish(s, "answered", "disconnected");
    }, RECONNECT_GRACE_MS);
  }

  return {
    start, accept, decline, end, rejoin, socketOpened, socketClosed,
    _state: () => ({ calls: calls.size, users: userCall.size }),
  };
}

module.exports = { createCallManager, callText, fmtDuration, RING_TIMEOUT_MS, RECONNECT_GRACE_MS };
