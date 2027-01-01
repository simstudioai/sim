-- The orphan knowledge-base binding sweep (SIM-2239) checks each workspace's live bindings against
-- `document` every run. It reached them through the workspace and context indexes and read every
-- other file in the workspace from the heap. This partial index holds only those bindings, with
-- `key`, so the scan and the anti-join probe are index-only.
--
-- Replay-safety: as 0547. `workspace_files` takes writes, so the build is CONCURRENTLY, below an
-- embedded COMMIT, and a failure there replays the whole file from the top. A replay moves only an
-- INVALID index left by a failed build aside to be dropped, so a valid one is kept.
DO $$
DECLARE
  target text := 'workspace_files_workspace_kb_binding_idx';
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
DROP INDEX CONCURRENTLY IF EXISTS "workspace_files_workspace_kb_binding_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "workspace_files_workspace_kb_binding_idx" ON "workspace_files" USING btree ("workspace_id","uploaded_at","key") WHERE "workspace_files"."context" = 'knowledge-base' AND "workspace_files"."deleted_at" IS NULL AND "workspace_files"."organization_id" IS NULL;--> statement-breakpoint
SET lock_timeout = '5s';
