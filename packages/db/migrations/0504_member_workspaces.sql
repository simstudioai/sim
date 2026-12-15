-- Member workspaces (SIM-1243): an organization setting that gives every member a workspace of
-- their own, and the column marking that workspace with its member. Every statement is
-- replay-safe.
-- migration-safe: additive for the deployed app; a defaulted boolean, a nullable column, a NOT VALID foreign key on an all-null column, and two new partial indexes built concurrently.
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
DO $$
DECLARE target text; recovery_name text;
BEGIN
  FOREACH target IN ARRAY ARRAY['workspace_member_user_unique', 'workspace_member_user_id_idx'] LOOP
    recovery_name := target || '_failed_0504';
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(recovery_name)
        AND (indisvalid OR indrelid <> 'workspace'::regclass)
    ) THEN
      RAISE EXCEPTION 'Refusing to drop unexpected recovery index %', recovery_name;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target)
        AND indrelid = 'workspace'::regclass AND NOT indisvalid
    ) THEN
      EXECUTE format('ALTER INDEX %I RENAME TO %I', target, recovery_name);
    END IF;
  END LOOP;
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
DROP INDEX CONCURRENTLY IF EXISTS "workspace_member_user_id_idx_failed_0504";
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "workspace_member_user_unique" ON "workspace" USING btree ("organization_id","member_user_id") WHERE "workspace"."member_user_id" IS NOT NULL AND "workspace"."archived_at" IS NULL;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "workspace_member_user_id_idx" ON "workspace" USING btree ("member_user_id") WHERE "workspace"."member_user_id" IS NOT NULL;
--> statement-breakpoint
SET lock_timeout = '5s';
