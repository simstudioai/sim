-- The budgeted share of a member's usage over a reporting window (SIM-1156). A reporting-window
-- payer matches usage rows by created_at, not by period stamps, and
-- usage_log_budget_member_period_idx keys the stamps before created_at, so subtracting a member's
-- budgeted usage over that window scanned every budgeted row the member ever had in the
-- organization. This partial index keys created_at right after the member, so that read is an
-- index-only range scan over the window.
--
-- Replay-safety: usage_log is a hot append-only ledger, so the build is CONCURRENTLY, below an
-- embedded COMMIT, and a failure there replays the whole file from the top. A failed concurrent
-- build leaves an INVALID index that IF NOT EXISTS would keep: the replay moves only that one aside
-- to be dropped, so a valid index built by an earlier attempt is kept as is (as in 0446 and 0513).
-- migration-safe: one partial index built concurrently on usage_log; additive, and the deployed app neither reads nor depends on it.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('usage_log_budget_member_created_at_idx_failed_0514')
      AND (indisvalid OR indrelid <> to_regclass('usage_log'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index usage_log_budget_member_created_at_idx_failed_0514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('usage_log_budget_member_created_at_idx')
      AND indrelid = to_regclass('usage_log') AND NOT indisvalid
  ) THEN
    ALTER INDEX "usage_log_budget_member_created_at_idx" RENAME TO "usage_log_budget_member_created_at_idx_failed_0514";
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "usage_log_budget_member_created_at_idx_failed_0514";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "usage_log_budget_member_created_at_idx" ON "usage_log" USING btree ("billing_entity_id","user_id","created_at","cost") WHERE "usage_log"."budget_workspace_id" IS NOT NULL;--> statement-breakpoint
SET lock_timeout = '5s';
