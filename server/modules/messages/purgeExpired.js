const store = require("../../db/store");

/**
 * Permanent removal of expired disappearing messages — the one approved exception to
 * "no data is ever deleted". Runs every 10 minutes in small batches.
 *
 * PURGE_MODE
 *   "dry" (default, also for any unknown value): counts and logs, deletes NOTHING.
 *   "live": deletes, in batches of BATCH_SIZE, at most MAX_BATCHES per run.
 *
 * Deleted: messages with expires_at < now (starred ones too), with their translations,
 * receipts, "delete for me" / star / pin marks and media links (ON DELETE CASCADE), and a
 * media file (DB row + storage object) only when no other message links or mentions it.
 * Never deleted: messages without expires_at, not yet expired, or in a Saved Messages
 * chat; avatar files; users, chats and every other table.
 * Logs carry counts only — never message text, names or ids.
 */
const INTERVAL_MS = 10 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 60 * 1000;
const BATCH_SIZE = 200;
const MAX_BATCHES = 10;

function purgeMode(env = process.env) {
  return String(env.PURGE_MODE || "").trim().toLowerCase() === "live" ? "live" : "dry";
}

/** Storage keys of one media_files row: media (+ thumbnail / poster) or voice audio. */
function storageKeys(file) {
  if (file.kind === "audio") return [`audio/${file.fileId}`];
  return [`media/${file.fileId}`, `media/${file.fileId}_thumb`, `media/${file.fileId}_poster`];
}

let running = false;

async function runPurge({ mode = purgeMode(), now = new Date(), storage = require("../../utils/storage"), log = console } = {}) {
  if (running) return { mode, skipped: true };
  running = true;
  try {
    const stats = await store.expiredMessageStats(now);
    const kept = `kept: ${stats.keptSaved} in Saved Messages; ${stats.notYetExpired} not yet expired`;
    if (mode !== "live") {
      log.log(`[purge] DRY RUN (PURGE_MODE is not "live"): ${stats.eligible} expired disappearing messages would be deleted `
        + `(${stats.starred} of them starred; ${stats.translations} translations, ${stats.mediaLinks} media links, at most ${stats.files} files); ${kept}. Nothing was deleted.`);
      return { mode: "dry", ...stats, deletedMessages: 0, deletedFiles: 0 };
    }

    let deletedMessages = 0, deletedFiles = 0, storageErrors = 0;
    for (let i = 0; i < MAX_BATCHES; i++) {
      const { deletedMessageIds, files } = await store.purgeExpiredMessagesBatch({ now, limit: BATCH_SIZE });
      deletedMessages += deletedMessageIds.length;
      for (const f of files) {
        for (const key of storageKeys(f)) {
          try { await storage.delete(key); } catch { storageErrors++; }
        }
        deletedFiles++;
      }
      if (deletedMessageIds.length < BATCH_SIZE) break;
    }
    if (deletedMessages > 0 || stats.eligible > 0) {
      log.log(`[purge] LIVE: deleted ${deletedMessages} expired disappearing messages and ${deletedFiles} files`
        + `${storageErrors ? ` (${storageErrors} storage deletes failed)` : ""}; ${kept}.`);
    }
    return { mode: "live", ...stats, deletedMessages, deletedFiles, storageErrors };
  } finally {
    running = false;
  }
}

/** Starts the 10-minute schedule (server/index.js). Timers are unref'd. */
function startPurgeSchedule() {
  const tick = () => runPurge().catch((err) => console.warn(`[purge] failed (${err?.name || "Error"}${err?.code ? ` ${err.code}` : ""})`));
  console.log(`  🧹 Expired-message purge every 10 min, PURGE_MODE=${purgeMode()}`);
  setTimeout(tick, FIRST_RUN_DELAY_MS).unref();
  setInterval(tick, INTERVAL_MS).unref();
}

module.exports = { runPurge, startPurgeSchedule, purgeMode, storageKeys, BATCH_SIZE, MAX_BATCHES, INTERVAL_MS };
