-- Account deletion (KVKK): set when the account is anonymized. Nullable, no default.
-- Non-destructive: existing rows keep NULL; no table rewrite.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
