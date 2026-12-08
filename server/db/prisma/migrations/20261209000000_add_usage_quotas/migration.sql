-- Usage quotas and the daily API spend (emergency brake). Two new, empty tables:
-- no existing table or row is touched. Numbers only, no message content.
CREATE TABLE IF NOT EXISTS "usage_daily" (
    "user_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "metric" VARCHAR(20) NOT NULL,
    "amount" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_daily_pkey" PRIMARY KEY ("user_id", "day", "metric")
);

CREATE TABLE IF NOT EXISTS "api_spend_daily" (
    "day" DATE NOT NULL,
    "provider" VARCHAR(20) NOT NULL,
    "micro_usd" BIGINT NOT NULL DEFAULT 0,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_spend_daily_pkey" PRIMARY KEY ("day", "provider")
);
