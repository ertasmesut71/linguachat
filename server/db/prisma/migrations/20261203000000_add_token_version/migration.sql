-- Session version: copied into every access/refresh token; incremented on
-- password reset/change and account deletion so all older tokens are rejected.
-- NOT NULL DEFAULT 0 is safe on PostgreSQL 11+: a constant default is stored as
-- table metadata (no table rewrite), existing rows read as 0, nothing is lost.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "token_version" INTEGER NOT NULL DEFAULT 0;
