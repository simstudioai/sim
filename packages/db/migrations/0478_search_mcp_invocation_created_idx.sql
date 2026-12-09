-- Indexes organization_search_mcp_invocation(created_at) for the retention sweep, which deletes
-- rows past their age across every organization; the (organization_id, created_at) index cannot
-- serve a range on created_at alone.
--
-- Replay-safety: as 0472. The build is CONCURRENTLY below an embedded COMMIT, and a replay moves
-- only an INVALID index left by a failed build aside to be dropped, keeping a valid one.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('organization_search_mcp_invocation_created_idx_failed')
      AND (indisvalid OR indrelid <> to_regclass('organization_search_mcp_invocation'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index organization_search_mcp_invocation_created_idx_failed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('organization_search_mcp_invocation_created_idx')
      AND indrelid = to_regclass('organization_search_mcp_invocation') AND NOT indisvalid
  ) THEN
    ALTER INDEX "organization_search_mcp_invocation_created_idx" RENAME TO "organization_search_mcp_invocation_created_idx_failed";
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "organization_search_mcp_invocation_created_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "organization_search_mcp_invocation_created_idx" ON "organization_search_mcp_invocation" USING btree ("created_at");--> statement-breakpoint
SET lock_timeout = '5s';
