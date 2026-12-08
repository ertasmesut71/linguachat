#!/usr/bin/env node
/**
 * READ-ONLY report: how many expired disappearing messages the purge job would delete
 * right now. Meant for the Render Shell (DATABASE_URL is already in the environment):
 *
 *   node server/scripts/purge-report.js
 *
 * Runs one SELECT (store.expiredMessageStats); writes and deletes nothing.
 * Prints counts only — never message text, names or ids.
 */
const store = require("../db/store");
const { purgeMode } = require("../modules/messages/purgeExpired");

async function main() {
  const s = await store.expiredMessageStats(new Date());
  console.log(`PURGE_MODE on this service: ${purgeMode()} (only "live" deletes)`);
  console.log(`Would be deleted now:   ${s.eligible} expired disappearing messages (${s.starred} of them starred)`);
  console.log(`  with them:            ${s.translations} translations, ${s.mediaLinks} media links, at most ${s.files} files`);
  console.log(`Kept (never deleted):   ${s.keptSaved} in Saved Messages`);
  console.log(`Not yet expired:        ${s.notYetExpired}`);
}

main()
  .catch((err) => {
    console.error(`Failed: ${err?.name || "Error"}${err?.code ? ` (${err.code})` : ""}`);
    process.exitCode = 1;
  })
  .finally(() => store.prisma.$disconnect());
