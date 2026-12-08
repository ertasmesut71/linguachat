/**
 * Voice message length limit: free 1 minute, Plus 2 minutes (speech-to-text is billed per minute).
 *
 * `duration` comes from the client, so the audio size is checked too: at most
 * 24 KB per allowed second (192 kbps, above what browsers record voice at) plus 64 KB
 * for container headers. A longer recording cannot pass by sending a small duration.
 */
const { plans } = require("../config/quotas");

const VOICE_MAX_SECONDS = { free: plans.free.voiceMaxSecondsPerMessage, plus: plans.plus.voiceMaxSecondsPerMessage };
const BYTES_PER_SECOND = 24 * 1024;
const HEADER_BYTES = 64 * 1024;
const DURATION_SLACK_SECONDS = 2; // the client timer rounds; allow a little over

function maxVoiceSeconds(user) {
  return user?.subscriptionStatus === "active" ? VOICE_MAX_SECONDS.plus : VOICE_MAX_SECONDS.free;
}

/** null when allowed, else { maxSeconds } for the error message. */
function checkVoiceLength(user, duration, byteLength) {
  const maxSeconds = maxVoiceSeconds(user);
  const seconds = Number(duration) || 0;
  if (seconds > maxSeconds + DURATION_SLACK_SECONDS) return { maxSeconds };
  if (byteLength > maxSeconds * BYTES_PER_SECOND + HEADER_BYTES) return { maxSeconds };
  return null;
}

module.exports = { VOICE_MAX_SECONDS, maxVoiceSeconds, checkVoiceLength };
