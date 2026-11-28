-- KVKK: consent recorded at signup (time + accepted text version). Nullable, no default.
-- Non-destructive: existing rows keep NULL; no table rewrite.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kvkk_accepted_at" TIMESTAMPTZ;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kvkk_version" TEXT;
