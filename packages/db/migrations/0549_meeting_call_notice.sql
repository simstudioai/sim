ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "call_notice_posted_at" timestamp;--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "call_notice_posted_in" text;
