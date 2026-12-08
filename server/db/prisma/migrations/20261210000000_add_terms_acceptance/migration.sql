-- Terms of Use: acceptance (together with the 18+ confirmation) recorded at signup or
-- on the acceptance screen: time + accepted text version. Nullable, no default.
-- Non-destructive: existing rows keep NULL (they are asked on their next sign-in).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "terms_accepted_at" TIMESTAMPTZ;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "terms_version" TEXT;
