-- Media access control: which chat members may read an uploaded file.
-- Additive only: two new tables (+ an index on the new table), then INSERTs into
-- those new tables. Existing tables are only READ (no UPDATE / DELETE / ALTER).

CREATE TABLE IF NOT EXISTS "media_files" (
    "file_id" VARCHAR(64) NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "uploaded_by" UUID,
    "purpose" VARCHAR(20) NOT NULL DEFAULT 'message',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "media_files_pkey" PRIMARY KEY ("file_id")
);

CREATE TABLE IF NOT EXISTS "media_file_messages" (
    "file_id" VARCHAR(64) NOT NULL,
    "message_id" UUID NOT NULL,
    "chat_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "media_file_messages_pkey" PRIMARY KEY ("file_id", "message_id"),
    CONSTRAINT "media_file_messages_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "media_files"("file_id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "media_file_messages_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_media_file_messages_chat" ON "media_file_messages"("chat_id");

-- ─── Backfill existing files (new tables only) ───

-- 1) Avatars (users.avatar_url = /api/media/<uuid>): readable by any signed-in user.
INSERT INTO "media_files" ("file_id", "kind", "uploaded_by", "purpose", "created_at")
SELECT substring(u."avatar_url" from '^/api/media/([0-9A-Fa-f-]{36})$'), 'media', u."id", 'avatar', u."updated_at"
FROM "users" u
WHERE u."avatar_url" ~ '^/api/media/[0-9A-Fa-f-]{36}$'
ON CONFLICT ("file_id") DO NOTHING;

-- 2) Message attachments (metadata.fileId); the first sender counts as the uploader.
INSERT INTO "media_files" ("file_id", "kind", "uploaded_by", "purpose", "created_at")
SELECT DISTINCT ON (m."metadata"->>'fileId') m."metadata"->>'fileId', 'media', m."sender_id", 'message', m."created_at"
FROM "messages" m
WHERE m."metadata"->>'fileId' ~ '^[0-9A-Fa-f-]{36}$'
ORDER BY m."metadata"->>'fileId', m."created_at"
ON CONFLICT ("file_id") DO NOTHING;

-- 3) Voice messages (metadata.audioId).
INSERT INTO "media_files" ("file_id", "kind", "uploaded_by", "purpose", "created_at")
SELECT DISTINCT ON (m."metadata"->>'audioId') m."metadata"->>'audioId', 'audio', m."sender_id", 'message', m."created_at"
FROM "messages" m
WHERE m."metadata"->>'audioId' ~ '^[0-9A-Fa-f-]{36}$'
ORDER BY m."metadata"->>'audioId', m."created_at"
ON CONFLICT ("file_id") DO NOTHING;

-- 4) Links: every message (deleted ones too — they block access) to its file.
INSERT INTO "media_file_messages" ("file_id", "message_id", "chat_id", "created_at")
SELECT m."metadata"->>'fileId', m."id", m."chat_id", m."created_at"
FROM "messages" m
JOIN "media_files" f ON f."file_id" = m."metadata"->>'fileId' AND f."kind" = 'media'
ON CONFLICT DO NOTHING;

INSERT INTO "media_file_messages" ("file_id", "message_id", "chat_id", "created_at")
SELECT m."metadata"->>'audioId', m."id", m."chat_id", m."created_at"
FROM "messages" m
JOIN "media_files" f ON f."file_id" = m."metadata"->>'audioId' AND f."kind" = 'audio'
ON CONFLICT DO NOTHING;
