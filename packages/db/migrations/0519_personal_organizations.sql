-- Re-runnable: databases that applied this change under its earlier numbering already hold the
-- type and the column.
DO $$ BEGIN
 CREATE TYPE "public"."organization_kind" AS ENUM('personal', 'team');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "kind" "organization_kind" DEFAULT 'team' NOT NULL;
