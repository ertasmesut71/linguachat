-- Session revocation: set when the password is reset or changed; access tokens
-- issued before this moment are rejected. Nullable, no default.
-- Non-destructive: existing rows keep NULL; no table rewrite.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_changed_at" TIMESTAMPTZ;
