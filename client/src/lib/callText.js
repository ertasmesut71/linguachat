/**
 * Text for a call log message (system message with metadata.call), seen from
 * the viewer's side: the callee had a missed call, the caller's call went
 * unanswered. Returns null for any other message.
 */
const fmt = (sec) => `${Math.floor((sec || 0) / 60)}:${String((sec || 0) % 60).padStart(2, "0")}`;

export function callLogText(message, myId) {
  const call = message?.metadata?.call;
  if (!call) return null;
  const outgoing = call.callerId === myId;
  if (call.status === "answered") return `📞 ${outgoing ? "Giden" : "Gelen"} arama · ${fmt(call.duration)}`;
  if (call.status === "declined") return outgoing ? "📞 Arama reddedildi" : "📞 Reddedilen arama";
  return outgoing ? "📞 Giden arama · yanıtsız" : "📞 Cevapsız arama";
}

/** A call the viewer could return: one they missed or declined. */
export function canCallBack(message, myId) {
  const call = message?.metadata?.call;
  return !!call && call.status !== "answered" && call.calleeId === myId;
}
