-- Admin panel: account suspension / ban fields on users (all nullable, no default,
-- so every existing row stays exactly as it is = active) and an audit log of admin
-- actions. Additive only: four new columns, one new table and its indexes.
-- users.role already exists (0_init); it is not touched.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "suspended_at" TIMESTAMPTZ(6);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "suspended_until" TIMESTAMPTZ(6);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "suspension_reason" VARCHAR(500);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "banned_at" TIMESTAMPTZ(6);

-- Who did what to whom, when and why. Never message content.
CREATE TABLE IF NOT EXISTS "admin_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "admin_id" UUID NOT NULL,
    "action" VARCHAR(30) NOT NULL,
    "target_user_id" UUID,
    "reason" VARCHAR(500),
    "details" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "admin_actions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "idx_admin_actions_created" ON "admin_actions"("created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_admin_actions_target" ON "admin_actions"("target_user_id", "created_at" DESC);
