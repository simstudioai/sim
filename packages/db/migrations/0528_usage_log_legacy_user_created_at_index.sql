-- A member's usage rows that predate billing attribution (SIM-1668). An organization member's
-- Stripe-period sum adds these through their workspace by created_at, and with no index on
-- that shape it read every row the member wrote in the period from the heap to find them. No row
-- is written without a billing entity any more, so this partial index stays the size it was built
-- at and a member with none in the period costs one descent.
--
-- Replay-safety: usage_log is a hot append-only ledger, so the build is CONCURRENTLY, below an
-- embedded COMMIT, and a failure there replays the whole file from the top. A failed concurrent
-- build leaves an INVALID index that IF NOT EXISTS would keep: the replay moves only that one aside
-- to be dropped, so a valid index built by an earlier attempt is kept as is (as in 0514).
-- migration-safe: one partial index built concurrently on usage_log; additive, and the deployed app neither reads nor depends on it.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('usage_log_legacy_user_created_at_idx_failed_0528')
      AND (indisvalid OR indrelid <> to_regclass('usage_log'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index usage_log_legacy_user_created_at_idx_failed_0528';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('usage_log_legacy_user_created_at_idx')
      AND indrelid = to_regclass('usage_log') AND NOT indisvalid
  ) THEN
    ALTER INDEX "usage_log_legacy_user_created_at_idx" RENAME TO "usage_log_legacy_user_created_at_idx_failed_0528";
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "usage_log_legacy_user_created_at_idx_failed_0528";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "usage_log_legacy_user_created_at_idx" ON "usage_log" USING btree ("user_id","created_at") WHERE "usage_log"."billing_entity_type" IS NULL;--> statement-breakpoint
SET lock_timeout = '5s';
