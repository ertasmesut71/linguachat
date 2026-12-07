import { t, hasKey } from "../i18n";

/**
 * Text for a call log message (system message with metadata.call), seen from
 * the viewer's side: the callee had a missed call, the caller's call went
 * unanswered. Returns null for any other message. In the interface language.
 */
const fmt = (sec) => `${Math.floor((sec || 0) / 60)}:${String((sec || 0) % 60).padStart(2, "0")}`;

export function callLogText(message, myId) {
  const call = message?.metadata?.call;
  if (!call) return null;
  const outgoing = call.callerId === myId;
  if (call.status === "answered") {
    return t(outgoing ? "callLog.outgoing" : "callLog.incoming", { duration: fmt(call.duration) });
  }
  if (call.status === "declined") return t(outgoing ? "callLog.declinedByOther" : "callLog.declined");
  return t(outgoing ? "callLog.noAnswer" : "callLog.missed");
}

/**
 * Text for a group system message. New ones carry metadata.event { key, vars }
 * and are shown in the interface language; older ones only have the stored
 * (English) content, which is shown as is.
 */
export function systemText(message) {
  const ev = message?.metadata?.event;
  if (ev?.key && hasKey(`system.${ev.key}`)) return t(`system.${ev.key}`, ev.vars || {});
  return message?.content || "";
}

/** A call the viewer could return: one they missed or declined. */
export function canCallBack(message, myId) {
  const call = message?.metadata?.call;
  return !!call && call.status !== "answered" && call.calleeId === myId;
}
