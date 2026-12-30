-- Readable-document counts per knowledge base (SIM-2147). A live document whose ACL is exactly the
-- workspace token and that has no requirement clauses is readable as its whole connector is, so the
-- count reads those from the first index alone and checks access once per connector; the second
-- holds every other live document, which is still checked one at a time.
--
-- Replay-safety: as 0545. `document` takes writes, so the builds are CONCURRENTLY, below an
-- embedded COMMIT, and a failure there replays the whole file from the top. A replay moves only an
-- INVALID index left by a failed build aside to be dropped, so a valid one is kept.
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'doc_kb_connector_scoped_access_count_idx',
    'doc_kb_document_scoped_access_count_idx'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target || '_failed')
        AND (indisvalid OR indrelid <> to_regclass('document'))
    ) THEN
      RAISE EXCEPTION 'Refusing to drop unexpected recovery index %_failed', target;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target)
        AND indrelid = to_regclass('document') AND NOT indisvalid
    ) THEN
      EXECUTE format('ALTER INDEX %I RENAME TO %I', target, target || '_failed');
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "doc_kb_connector_scoped_access_count_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "doc_kb_document_scoped_access_count_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "doc_kb_connector_scoped_access_count_idx" ON "document" USING btree ("knowledge_base_id","connector_id","token_count","id") WHERE "document"."user_excluded" = false AND "document"."archived_at" IS NULL AND "document"."deleted_at" IS NULL AND "document"."acl" = ARRAY['ws']::text[] AND "document"."acl_requirements" = '[]'::jsonb;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "doc_kb_document_scoped_access_count_idx" ON "document" USING btree ("knowledge_base_id") WHERE "document"."user_excluded" = false AND "document"."archived_at" IS NULL AND "document"."deleted_at" IS NULL AND NOT ("document"."acl" = ARRAY['ws']::text[] AND "document"."acl_requirements" = '[]'::jsonb);--> statement-breakpoint
SET lock_timeout = '5s';
