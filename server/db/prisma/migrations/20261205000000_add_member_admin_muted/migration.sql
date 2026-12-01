-- Group admin mute ("may not send messages"), separate from chat_members.muted,
-- which is the member's own notification mute. Additive only: existing rows read
-- as false (constant default, no table rewrite on PostgreSQL 11+), nothing is lost.
ALTER TABLE "chat_members" ADD COLUMN IF NOT EXISTS "admin_muted" BOOLEAN NOT NULL DEFAULT false;
