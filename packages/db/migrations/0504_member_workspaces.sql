-- Member workspaces (SIM-1243): an organization setting that gives every member a workspace of
-- their own, and the column marking that workspace with its member. Both are additive: the
-- deployed app never reads them, the setting defaults off, and the column stays null. Every
-- statement is replay-safe.
-- migration-safe: additive for the deployed app; a defaulted boolean, a nullable column, a NOT VALID foreign key on an all-null column, and a new partial unique index built concurrently.
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "member_workspaces_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN IF NOT EXISTS "member_user_id" text;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workspace_member_user_id_user_id_fk' AND conrelid = 'workspace'::regclass
  ) THEN
    ALTER TABLE "workspace" ADD CONSTRAINT "workspace_member_user_id_user_id_fk" FOREIGN KEY ("member_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
-- A failed concurrent build leaves an INVALID index that IF NOT EXISTS would skip: move it aside
-- so the build below replaces it.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('workspace_member_user_unique_failed_0504')
      AND (indisvalid OR indrelid <> 'workspace'::regclass)
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index workspace_member_user_unique_failed_0504';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('workspace_member_user_unique')
      AND indrelid = 'workspace'::regclass AND NOT indisvalid
  ) THEN
    ALTER INDEX "workspace_member_user_unique" RENAME TO "workspace_member_user_unique_failed_0504";
  END IF;
END $$;
--> statement-breakpoint
COMMIT;
--> statement-breakpoint
ALTER TABLE "workspace" VALIDATE CONSTRAINT "workspace_member_user_id_user_id_fk";
--> statement-breakpoint
SET lock_timeout = 0;
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workspace_member_user_unique_failed_0504";
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "workspace_member_user_unique" ON "workspace" USING btree ("organization_id","member_user_id") WHERE "workspace"."member_user_id" IS NOT NULL AND "workspace"."archived_at" IS NULL;
--> statement-breakpoint
SET lock_timeout = '5s';
