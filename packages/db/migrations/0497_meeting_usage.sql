-- The time a meeting records and how much of it has been billed, and the usage source it is billed
-- under. The new enum value is only added here, never used. Every statement is idempotent so a
-- replay re-runs cleanly.
ALTER TYPE "public"."usage_log_source" ADD VALUE IF NOT EXISTS 'meeting';--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "recorded_ms" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "billed_ms" integer DEFAULT 0 NOT NULL;
