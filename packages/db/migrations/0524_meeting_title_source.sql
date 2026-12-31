-- Who gave a meeting its title, so that a better one replaces it only when no person chose it.
-- Every statement is replay-safe.
DO $$ BEGIN
  CREATE TYPE "public"."meeting_title_source" AS ENUM('automatic', 'summary', 'calendar', 'owner');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
-- migration-safe: a constant default, so adding it rewrites nothing; rows already there and rows the deployed app inserts count as named by their owner and are never renamed.
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "title_source" "meeting_title_source" DEFAULT 'owner' NOT NULL;
