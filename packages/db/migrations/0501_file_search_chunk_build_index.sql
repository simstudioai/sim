-- Adds the chunk's build and fragment flag as keys of the search trigram indexes. A per-file
-- lookup then intersects that file's chunks instead of every chunk of its owner, and the
-- three-character long-line prefilter applies only to fragment rows. The new indexes are built
-- before the old ones are dropped; a deployed reader's predicates are a prefix of the new keys,
-- so it keeps an index throughout.
-- A failed concurrent build leaves an INVALID index that IF NOT EXISTS would skip: move it aside
-- so the build below replaces it.
DO $$
DECLARE target text; recovery_name text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'workspace_file_search_chunk_build_content_idx',
    'file_search_chunk_owner_build_content_idx'
  ] LOOP
    recovery_name := target || '_failed_0501';
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(recovery_name)
        AND (indisvalid OR indrelid <> 'workspace_file_search_chunk'::regclass)
    ) THEN
      RAISE EXCEPTION 'Refusing to drop unexpected recovery index %', recovery_name;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target)
        AND indrelid = 'workspace_file_search_chunk'::regclass AND NOT indisvalid
    ) THEN
      EXECUTE format('ALTER INDEX %I RENAME TO %I', target, recovery_name);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
COMMIT;
--> statement-breakpoint
SET lock_timeout = 0;
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workspace_file_search_chunk_build_content_idx_failed_0501";
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "workspace_file_search_chunk_build_content_idx" ON "workspace_file_search_chunk" USING gin ("workspace_id" text_ops,"build_id" text_ops,"fragment" bool_ops,"content" gin_trgm_ops) WITH (fastupdate=off);
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "file_search_chunk_owner_build_content_idx_failed_0501";
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "file_search_chunk_owner_build_content_idx" ON "workspace_file_search_chunk" USING gin ("entity_type" text_ops,"entity_id" text_ops,"build_id" text_ops,"fragment" bool_ops,"content" gin_trgm_ops) WITH (fastupdate=off) WHERE "workspace_file_search_chunk"."entity_type" = 'project';
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workspace_file_search_chunk_content_idx";
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "file_search_chunk_owner_content_idx";
--> statement-breakpoint
SET lock_timeout = '5s';
