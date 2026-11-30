-- Per-number SMS rate limit (password reset by SMS). Only an HMAC-SHA256 of the
-- phone number is stored, never the number. New, empty table — no existing
-- table or row is touched.
CREATE TABLE IF NOT EXISTS "sms_rate_limits" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "phone_hash" VARCHAR(64) NOT NULL,
    "purpose" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sms_rate_limits_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "idx_sms_rate_limits_lookup" ON "sms_rate_limits"("phone_hash", "purpose", "created_at");
CREATE INDEX IF NOT EXISTS "idx_sms_rate_limits_created" ON "sms_rate_limits"("created_at");
