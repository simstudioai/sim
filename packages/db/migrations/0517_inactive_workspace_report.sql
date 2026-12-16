-- The organization's monthly inactive workspace report: whether it is on, and when it was last claimed (SIM-1251).
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "inactive_workspace_report_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "inactive_workspace_report_sent_at" timestamp;
