-- Expired disappearing-message purge (modules/messages/purgeExpired.js) looks rows up by
-- expires_at. Additive only: one new index; no table or row changes.
CREATE INDEX IF NOT EXISTS "idx_messages_expires_at" ON "messages"("expires_at");
