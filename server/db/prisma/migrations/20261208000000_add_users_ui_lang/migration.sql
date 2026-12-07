-- Interface language chosen in the profile ("tr" | "en").
-- NULL = follow the device language. Additive only: one nullable column.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "ui_lang" VARCHAR(10);
