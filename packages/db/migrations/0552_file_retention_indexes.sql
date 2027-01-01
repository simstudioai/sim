-- Retention looks up one owner's expired files. The index on "deleted_at" alone matched that lookup,
-- so the planner could pick it and read every tenant's deleted files. Workspace lookups already have
-- "workspace_files_workspace_deleted_partial_idx"; organizations get their own before it is dropped.
--
-- Replay-safety: as 0547. `workspace_files` takes writes, so the build and drop are CONCURRENTLY, below
-- an embedded COMMIT, and a failure there replays the whole file from the top. A replay moves only an
-- INVALID index left by a failed build aside to be dropped, so a valid one is kept.
DO $$
DECLARE
  target text := 'workspace_files_organization_deleted_partial_idx';
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target || '_failed')
      AND (indisvalid OR indrelid <> to_regclass('workspace_files'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index %_failed', target;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target)
      AND indrelid = to_regclass('workspace_files') AND NOT indisvalid
  ) THEN
    EXECUTE format('ALTER INDEX %I RENAME TO %I', target, target || '_failed');
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workspace_files_organization_deleted_partial_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "workspace_files_organization_deleted_partial_idx" ON "workspace_files" USING btree ("organization_id","deleted_at") WHERE "workspace_files"."organization_id" IS NOT NULL AND "workspace_files"."workspace_id" IS NULL AND "workspace_files"."deleted_at" IS NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workspace_files_deleted_at_idx";--> statement-breakpoint
SET lock_timeout = '5s';
