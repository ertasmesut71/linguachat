-- One-to-one calls (translated voice call, step 1: ringing / accept / decline /
-- missed). Additive only: one new table and its indexes; no existing table changes.
CREATE TABLE IF NOT EXISTS "calls" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "chat_id" UUID NOT NULL,
    "caller_id" UUID NOT NULL,
    "callee_id" UUID NOT NULL,
    "type" VARCHAR(10) NOT NULL DEFAULT 'voice',
    "status" VARCHAR(20) NOT NULL,
    "end_reason" VARCHAR(20),
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_at" TIMESTAMPTZ(6),
    "ended_at" TIMESTAMPTZ(6),
    CONSTRAINT "calls_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "calls_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "chats"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_calls_chat" ON "calls"("chat_id", "started_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_calls_callee" ON "calls"("callee_id", "started_at" DESC);
