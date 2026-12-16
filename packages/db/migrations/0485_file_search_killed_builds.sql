-- Lets the next run to begin a build recognize a predecessor killed mid-build, and stop handing a
-- revision new runs once its builds keep getting killed, unless its compiled inputs change.
-- All three columns are additive: the released app inserts revisions without them and gets the
-- defaults, and adding a nullable column or one with a constant default rewrites no rows. IF NOT EXISTS
-- keeps a replay idempotent when an earlier migration's embedded COMMIT leaves this one in autocommit.
ALTER TABLE "workspace_file_search_revision" ADD COLUMN IF NOT EXISTS "build_started_at" timestamp;--> statement-breakpoint
ALTER TABLE "workspace_file_search_revision" ADD COLUMN IF NOT EXISTS "abandoned_builds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_file_search_revision" ADD COLUMN IF NOT EXISTS "last_build_artifact_key" text;
