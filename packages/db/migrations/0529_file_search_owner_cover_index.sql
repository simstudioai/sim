-- The search backfill's hourly walk over every live workspace and project file (SIM-1696). Its
-- keyset index supplied the order but not the columns the walk reads, so every page visited the
-- heap once per file returned. This index has the same order and predicate, plus `project_id` and
-- `workspace_id` as trailing keys (`id` is unique, so the order is unchanged), which makes each page
-- an index-only scan. It replaces the old index, which nothing else reads.
--
-- Replay-safety: workspace_files is written on every upload and edit, so the build and the drop are
-- CONCURRENTLY, below an embedded COMMIT, and a failure there replays the whole file from the top.
-- A failed concurrent build leaves an INVALID index that IF NOT EXISTS would keep: the replay moves
-- only that one aside to be dropped, so a valid index built by an earlier attempt is kept as is (as
-- in 0528). The old index is dropped only after the new one is built, so the walk always has one.
--
-- The walk also probes workspace_file_search_revision once per file. Its rows are rewritten as files
-- are re-indexed, and at the default 20% scale factor dead versions build up for days between
-- vacuums, so the visibility map goes stale and each probe visits the heap. 2% mirrors
-- workspace_files (0440) and keeps most of those probes index-only. Replay-safe: it sets fixed values.
-- migration-safe: one partial index built concurrently on workspace_files, then the index it supersedes dropped concurrently; the deployed walk's query is served by either. The revision table's autovacuum setting is a catalog update under SHARE UPDATE EXCLUSIVE, which reads and writes do not wait on, with no row rewrite.
ALTER TABLE "workspace_file_search_revision" SET (autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.01);--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('workspace_files_search_owner_cover_idx_failed_0529')
      AND (indisvalid OR indrelid <> to_regclass('workspace_files'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index workspace_files_search_owner_cover_idx_failed_0529';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('workspace_files_search_owner_cover_idx')
      AND indrelid = to_regclass('workspace_files') AND NOT indisvalid
  ) THEN
    ALTER INDEX "workspace_files_search_owner_cover_idx" RENAME TO "workspace_files_search_owner_cover_idx_failed_0529";
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workspace_files_search_owner_cover_idx_failed_0529";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "workspace_files_search_owner_cover_idx" ON "workspace_files" USING btree ((CASE WHEN "project_id" IS NOT NULL THEN 'project' ELSE 'workspace' END),coalesce("project_id", "workspace_id"),"id","project_id","workspace_id") WHERE "workspace_files"."deleted_at" IS NULL AND (("workspace_files"."context" = 'workspace' AND "workspace_files"."workspace_id" IS NOT NULL) OR ("workspace_files"."context" = 'project' AND "workspace_files"."project_id" IS NOT NULL));--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workspace_files_search_owner_keyset_idx";--> statement-breakpoint
SET lock_timeout = '5s';
