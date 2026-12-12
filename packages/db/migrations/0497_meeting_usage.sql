-- What a meeting records of its billing and removal: the time it recorded and how much of that has
-- been billed, whether its transcript is still being deleted, when its owner left, and when its
-- purge began. Also the usage source it is billed under, only added here, never used. Every
-- statement is idempotent so a replay re-runs cleanly.
ALTER TYPE "public"."usage_log_source" ADD VALUE IF NOT EXISTS 'meeting';--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "recorded_ms" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "billed_ms" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "transcript_deleting" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "owner_left_at" timestamp;--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "purge_started_at" timestamp;
