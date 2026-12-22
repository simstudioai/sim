-- Retired workspaces (SIM-1243): when a member leaves, their member workspace is retired instead of
-- handed to the organization. Every statement is replay-safe.
-- migration-safe: additive for the deployed app; a nullable column and a new partial index built concurrently.
ALTER TABLE "workspace" ADD COLUMN IF NOT EXISTS "retired_at" timestamp;
--> statement-breakpoint
-- A failed concurrent build leaves an INVALID index that IF NOT EXISTS would skip: move it aside
-- so the build below replaces it.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('workspace_retired_at_idx_failed_0505')
      AND (indisvalid OR indrelid <> 'workspace'::regclass)
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index workspace_retired_at_idx_failed_0505';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('workspace_retired_at_idx')
      AND indrelid = 'workspace'::regclass AND NOT indisvalid
  ) THEN
    ALTER INDEX "workspace_retired_at_idx" RENAME TO "workspace_retired_at_idx_failed_0505";
  END IF;
END $$;
--> statement-breakpoint
COMMIT;
--> statement-breakpoint
SET lock_timeout = 0;
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workspace_retired_at_idx_failed_0505";
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "workspace_retired_at_idx" ON "workspace" USING btree ("retired_at") WHERE "workspace"."retired_at" IS NOT NULL AND "workspace"."archived_at" IS NULL;
--> statement-breakpoint
SET lock_timeout = '5s';
