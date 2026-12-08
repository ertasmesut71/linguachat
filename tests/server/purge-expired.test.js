const fs = require("fs");
const path = require("path");
const { createMemoryStore } = require("../helpers/buildApp");

/**
 * Permanent removal of expired disappearing messages (modules/messages/purgeExpired.js).
 * - PURGE_MODE "dry" (default, and any value other than "live") counts and logs only.
 * - "live" deletes only messages with expires_at < now, in batches, with their
 *   translations / receipts / marks / media links, and a file only when no other
 *   message links or mentions it.
 * - Starred expired messages are deleted too (star marks go with them).
 * - Never: messages without expires_at, not yet expired, or in Saved Messages;
 *   users, chats.
 */

const ROOT = path.resolve(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const HOUR = 3600e3;

let store, purge;
function load() {
  jest.resetModules();
  store = createMemoryStore();
  jest.doMock(path.resolve(__dirname, "../../server/db/store.js"), () => store, { virtual: false });
  purge = require("../../server/modules/messages/purgeExpired");
}

const quietLog = () => { const lines = []; return { lines, log: (s) => lines.push(s) }; };
const fakeStorage = () => { const keys = []; return { keys, delete: async (k) => { keys.push(k); } }; };

/** Fixture: every kind of message the purge must tell apart. */
async function fixture() {
  const a = await store.createUser({ email: "a@p.io", passwordHash: "x", displayName: "A" });
  const b = await store.createUser({ email: "b@p.io", passwordHash: "x", displayName: "B" });
  const chat = await store.createChat({ type: "direct", createdBy: a.id });
  const saved = await store.createChat({ type: "direct", name: "Saved Messages", createdBy: a.id });
  const at = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();
  const msg = async (key, { chatId = chat.id, expires, content = `secret text ${key}`, metadata = {}, replyToId } = {}) => {
    const m = await store.createMessage({ chatId, senderId: a.id, content, metadata, replyToId });
    store._raw.messages.get(m.id).expiresAt = expires === undefined ? null : at(expires);
    return m.id;
  };
  const ids = {};
  ids.expiredOwnFile = await msg("1", { expires: -HOUR, metadata: { fileId: "f1" } });
  ids.expiredSharedFile = await msg("2", { expires: -HOUR, metadata: { fileId: "f2" } });
  ids.notYetExpired = await msg("3", { expires: +HOUR, metadata: { fileId: "f2" } });
  ids.noTimer = await msg("4", { content: "see /api/media/f3" });
  ids.expiredStarred = await msg("5", { expires: -HOUR });
  ids.inSaved = await msg("6", { chatId: saved.id, expires: -HOUR });
  ids.expiredMentionedFile = await msg("7", { expires: -HOUR, metadata: { fileId: "f3" } });
  ids.replyToExpired = await msg("8", { expires: +HOUR, replyToId: ids.expiredOwnFile });
  ids.expiredVoice = await msg("9", { expires: -2 * HOUR, metadata: { audioId: "a9" } });

  await store.starMessage(ids.expiredStarred, b.id);
  await store.starMessage(ids.notYetExpired, b.id);
  store._raw.translations.set(`${ids.expiredOwnFile}:tr`, { messageId: ids.expiredOwnFile, targetLang: "tr", translatedText: "bir" });
  store._raw.translations.set(`${ids.notYetExpired}:tr`, { messageId: ids.notYetExpired, targetLang: "tr", translatedText: "üç" });
  await store.upsertReceipt(ids.expiredOwnFile, b.id, "delivered");
  await store.upsertReceipt(ids.notYetExpired, b.id, "delivered");
  for (const [fileId, kind] of [["f1", "media"], ["f2", "media"], ["f3", "media"], ["a9", "audio"]]) {
    await store.createMediaFile({ fileId, kind, uploadedBy: a.id });
  }
  const link = (fileId, messageId) => store.linkMediaFileToMessage({ fileId, messageId, chatId: chat.id });
  await link("f1", ids.expiredOwnFile);
  await link("f2", ids.expiredSharedFile);
  await link("f2", ids.notYetExpired);
  await link("f3", ids.expiredMentionedFile);
  await link("a9", ids.expiredVoice);
  return { a, b, chat, saved, ids };
}

describe("PURGE_MODE", () => {
  beforeEach(load);
  test.each([[undefined, "dry"], ["", "dry"], ["dry", "dry"], ["true", "dry"], ["yes", "dry"], ["delete", "dry"], ["live", "live"], [" LIVE ", "live"]])(
    "PURGE_MODE=%p → %s", (value, mode) => {
      expect(purge.purgeMode(value === undefined ? {} : { PURGE_MODE: value })).toBe(mode);
    });
});

describe("Dry mode deletes nothing", () => {
  beforeEach(load);

  test("counts and logs; every message, translation, receipt, file and storage object stays", async () => {
    await fixture();
    const before = {
      messages: store._raw.messages.size, translations: store._raw.translations.size,
      receipts: store._raw.receipts.size, files: store._raw.mediaFiles.size, links: store._raw.mediaFileLinks.length,
    };
    const storage = fakeStorage();
    const out = quietLog();
    const r = await purge.runPurge({ mode: "dry", storage, log: out });
    expect(r).toMatchObject({
      mode: "dry", eligible: 5, starred: 1, keptSaved: 1, notYetExpired: 2,
      translations: 1, mediaLinks: 4, files: 3, deletedMessages: 0, deletedFiles: 0,
    });
    expect({
      messages: store._raw.messages.size, translations: store._raw.translations.size,
      receipts: store._raw.receipts.size, files: store._raw.mediaFiles.size, links: store._raw.mediaFileLinks.length,
    }).toEqual(before);
    expect(storage.keys).toEqual([]);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toMatch(/^\[purge\] DRY RUN .*: 5 expired disappearing messages would be deleted \(1 of them starred; .*Nothing was deleted\.$/);
  });

  test("the default (no PURGE_MODE) is dry", async () => {
    await fixture();
    const prev = process.env.PURGE_MODE;
    delete process.env.PURGE_MODE;
    try {
      const n = store._raw.messages.size;
      const r = await purge.runPurge({ storage: fakeStorage(), log: quietLog() });
      expect(r.mode).toBe("dry");
      expect(store._raw.messages.size).toBe(n);
    } finally {
      if (prev !== undefined) process.env.PURGE_MODE = prev;
    }
  });

  test("logs carry counts only: no message text, names or ids", async () => {
    const { ids } = await fixture();
    for (const mode of ["dry", "live"]) {
      const out = quietLog();
      await purge.runPurge({ mode, storage: fakeStorage(), log: out });
      const text = out.lines.join("\n");
      expect(text).not.toMatch(/secret text|f1|a9|@p\.io/);
      for (const id of Object.values(ids)) expect(text).not.toContain(id);
    }
  });
});

describe("Live mode deletes only expired disappearing messages", () => {
  beforeEach(load);

  test("expired ones (starred too) go with their translations / receipts / stars; Saved Messages, no timer, not yet expired stay", async () => {
    const { ids } = await fixture();
    const users = store._raw.users.size, chats = store._raw.chats.size;
    const storage = fakeStorage();
    const r = await purge.runPurge({ mode: "live", storage, log: quietLog() });
    expect(r).toMatchObject({ mode: "live", deletedMessages: 5, deletedFiles: 2, storageErrors: 0 });

    const left = new Set(store._raw.messages.keys());
    for (const k of ["expiredOwnFile", "expiredSharedFile", "expiredMentionedFile", "expiredVoice", "expiredStarred"]) expect([k, left.has(ids[k])]).toEqual([k, false]);
    for (const k of ["notYetExpired", "noTimer", "inSaved", "replyToExpired"]) expect([k, left.has(ids[k])]).toEqual([k, true]);

    expect([...store._raw.translations.keys()]).toEqual([`${ids.notYetExpired}:tr`]);
    expect([...store._raw.receipts.keys()].every((k) => !k.startsWith(ids.expiredOwnFile))).toBe(true);
    expect([...store._raw.receipts.keys()].some((k) => k.startsWith(ids.notYetExpired))).toBe(true);
    expect(store._raw.messages.get(ids.replyToExpired).replyToId).toBeNull(); // the reply stays, its quote link is cleared
    // The expired message's star goes with it; a star on a live message stays.
    expect([...store._raw.starredMessages].some((k) => k.startsWith(ids.expiredStarred))).toBe(false);
    expect([...store._raw.starredMessages].some((k) => k.startsWith(ids.notYetExpired))).toBe(true);
    expect(store._raw.users.size).toBe(users);
    expect(store._raw.chats.size).toBe(chats);
  });

  test("a file is deleted (row + storage) only when no other message links or mentions it", async () => {
    await fixture();
    const storage = fakeStorage();
    await purge.runPurge({ mode: "live", storage, log: quietLog() });
    expect(storage.keys.sort()).toEqual(["audio/a9", "media/f1", "media/f1_poster", "media/f1_thumb"]);
    expect([...store._raw.mediaFiles.keys()].sort()).toEqual(["f2", "f3"]); // f2: still linked; f3: mentioned in a kept message
    expect(store._raw.mediaFileLinks.map((l) => l.fileId)).toEqual(["f2"]);
  });

  test("avatar files are never deleted, even if wrongly linked to an expired message", async () => {
    const { ids, chat } = await fixture();
    await store.createMediaFile({ fileId: "av1", kind: "media", purpose: "avatar" });
    await store.linkMediaFileToMessage({ fileId: "av1", messageId: ids.expiredSharedFile, chatId: chat.id });
    const storage = fakeStorage();
    await purge.runPurge({ mode: "live", storage, log: quietLog() });
    expect(store._raw.mediaFiles.has("av1")).toBe(true);
    expect(storage.keys.some((k) => k.includes("av1"))).toBe(false);
  });

  test("a second run finds nothing more to delete", async () => {
    await fixture();
    await purge.runPurge({ mode: "live", storage: fakeStorage(), log: quietLog() });
    const again = await purge.runPurge({ mode: "live", storage: fakeStorage(), log: quietLog() });
    expect(again).toMatchObject({ eligible: 0, deletedMessages: 0, deletedFiles: 0 });
  });

  test("small batches: at most BATCH_SIZE × MAX_BATCHES per run, the rest next run", async () => {
    const u = await store.createUser({ email: "c@p.io", passwordHash: "x", displayName: "C" });
    const chat = await store.createChat({ type: "direct", createdBy: u.id });
    const total = purge.BATCH_SIZE * purge.MAX_BATCHES + 5;
    for (let i = 0; i < total; i++) {
      const m = await store.createMessage({ chatId: chat.id, senderId: u.id, content: "x" });
      store._raw.messages.get(m.id).expiresAt = new Date(Date.now() - HOUR - i).toISOString();
    }
    const spy = jest.spyOn(store, "purgeExpiredMessagesBatch");
    const first = await purge.runPurge({ mode: "live", storage: fakeStorage(), log: quietLog() });
    expect(first.deletedMessages).toBe(purge.BATCH_SIZE * purge.MAX_BATCHES);
    expect(spy).toHaveBeenCalledTimes(purge.MAX_BATCHES);
    for (const call of spy.mock.calls) expect(call[0].limit).toBe(purge.BATCH_SIZE);
    const second = await purge.runPurge({ mode: "live", storage: fakeStorage(), log: quietLog() });
    expect(second.deletedMessages).toBe(5);
    expect(store._raw.messages.size).toBe(0);
  });

  test("a storage failure is counted, the run goes on", async () => {
    await fixture();
    const storage = { delete: async () => { throw new Error("R2 down"); } };
    const r = await purge.runPurge({ mode: "live", storage, log: quietLog() });
    expect(r).toMatchObject({ deletedMessages: 5, deletedFiles: 2, storageErrors: 4 });
  });

  test("storage keys per file kind", () => {
    expect(purge.storageKeys({ fileId: "x", kind: "media" })).toEqual(["media/x", "media/x_thumb", "media/x_poster"]);
    expect(purge.storageKeys({ fileId: "y", kind: "audio" })).toEqual(["audio/y"]);
  });
});

describe("Real store, schedule, migration and report (source-level)", () => {
  const storeSrc = read("server/db/store.js");
  const block = storeSrc.slice(storeSrc.indexOf("async expiredMessageStats"), storeSrc.indexOf("}, { timeout: 30_000 });"));

  test("eligibility: expires_at set and passed, not in Saved Messages (starred included) — checked again in the DELETE", () => {
    expect(block).toMatch(/const eligible = `m\.expires_at IS NOT NULL AND m\.expires_at < \$1\s+AND NOT EXISTS \(SELECT 1 FROM chats c WHERE c\.id = m\.chat_id AND c\.type = 'direct' AND c\.name = \$2\)`;/);
    // Starred no longer protects an expired message (its star rows go by ON DELETE CASCADE).
    const batch = block.slice(block.indexOf("async purgeExpiredMessagesBatch"));
    expect(batch).not.toMatch(/starred_messages/);
    expect(block).toMatch(/eligible AS \(SELECT id FROM expired WHERE NOT saved\)/);
    expect(block).toMatch(/DELETE FROM messages m WHERE m\.id = ANY\(\$3::uuid\[\]\) AND \$\{eligible\} RETURNING m\.id/);
    expect(block).toMatch(/LIMIT \$3 FOR UPDATE OF m SKIP LOCKED/);
    // Deletes only messages and media_files rows; nothing else by name.
    const deletes = [...block.matchAll(/DELETE FROM (\w+)/g)].map((m) => m[1]);
    expect(deletes).toEqual(["messages", "media_files"]);
    expect(block).toMatch(/DELETE FROM media_files WHERE file_id = ANY\(\$1::text\[\]\) AND purpose = 'message'/);
    expect(block).not.toMatch(/\.(delete|deleteMany|update|updateMany)\(/);
  });

  test("the stats query only reads", () => {
    const stats = block.slice(0, block.indexOf("* Live purge of ONE batch"));
    expect(stats).toContain("prisma.$queryRawUnsafe(");
    expect(stats).not.toMatch(/\b(DELETE|UPDATE|INSERT|TRUNCATE|DROP)\b/);
  });

  test("server/index.js starts the 10-minute schedule; timers do not keep the process alive", () => {
    expect(read("server/index.js")).toContain('require("./modules/messages/purgeExpired").startPurgeSchedule();');
    const src = read("server/modules/messages/purgeExpired.js");
    expect(src).toMatch(/setInterval\(tick, INTERVAL_MS\)\.unref\(\)/);
    expect(src).toMatch(/setTimeout\(tick, FIRST_RUN_DELAY_MS\)\.unref\(\)/);
    load();
    expect(purge.INTERVAL_MS).toBe(10 * 60 * 1000);
  });

  test("migration only adds an index", () => {
    const sql = read("server/db/prisma/migrations/20261212000000_add_messages_expires_at_index/migration.sql");
    const statements = sql.split("\n").filter((l) => l.trim() && !l.trim().startsWith("--"));
    expect(statements).toEqual(['CREATE INDEX IF NOT EXISTS "idx_messages_expires_at" ON "messages"("expires_at");']);
  });

  test("purge-report.js (Render Shell) only reads", () => {
    const src = read("server/scripts/purge-report.js");
    expect(src).toContain("store.expiredMessageStats(new Date())");
    expect(src).not.toMatch(/purgeExpiredMessagesBatch|runPurge|\$executeRaw|DELETE|\.delete\(/);
  });
});

describe("Documentation", () => {
  test("CLAUDE.md records the one approved deletion exception", () => {
    const md = read("CLAUDE.md");
    expect(md).toContain("- Mevcut kullanıcı, sohbet ve mesaj verisi silinemez\n  - Tek istisna (3 Aralık 2026 onaylı): süresi dolmuş kaybolan mesajlar (expires_at < şimdi) ve yalnızca onlara bağlı kayıt/dosyalar PURGE_MODE=live iken kalıcı silinebilir. Başka hiçbir veri silinmez.");
  });

  test("purge-report.js counts starred expired messages as to be deleted; only Saved Messages are kept", () => {
    const src = read("server/scripts/purge-report.js");
    expect(src).toContain("${s.eligible} expired disappearing messages (${s.starred} of them starred)");
    expect(src).toContain("Kept (never deleted):   ${s.keptSaved} in Saved Messages");
    expect(src).not.toMatch(/keptStarred/);
  });
});
