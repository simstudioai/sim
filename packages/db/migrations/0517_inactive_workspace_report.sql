-- The organization's monthly inactive workspace report: whether it is on, when it was last claimed,
-- and each workspace's last run, which deleted workflows and log retention cannot erase (SIM-1251).
-- No backfill: until a run stamps it, the report reads workflow.last_run_at and the activity rollup.
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "inactive_workspace_report_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "inactive_workspace_report_sent_at" timestamp;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN IF NOT EXISTS "last_run_at" timestamp;
