-- The organization usage breakdown by workflow over a `created_at` window (SIM-2228). The
-- entity index it used lacks `workflow_id`, so a large organization's read fetched every row in
-- the window from the heap and ran long enough for the read replica to cancel it. This one
-- covers it.
--
-- Replay-safety: as 0547. `usage_log` takes writes, so the build is CONCURRENTLY, below an
-- embedded COMMIT, and a failure there replays the whole file from the top. A replay moves only an
-- INVALID index left by a failed build aside to be dropped, so a valid one is kept.
DO $$
DECLARE
  target text := 'usage_log_billing_entity_workflow_created_at_idx';
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target || '_failed')
      AND (indisvalid OR indrelid <> to_regclass('usage_log'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index %_failed', target;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target)
      AND indrelid = to_regclass('usage_log') AND NOT indisvalid
  ) THEN
    EXECUTE format('ALTER INDEX %I RENAME TO %I', target, target || '_failed');
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "usage_log_billing_entity_workflow_created_at_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "usage_log_billing_entity_workflow_created_at_idx" ON "usage_log" USING btree ("billing_entity_type","billing_entity_id","created_at","workflow_id","cost") WHERE "usage_log"."billing_entity_type" IS NOT NULL AND "usage_log"."workflow_id" IS NOT NULL;--> statement-breakpoint
SET lock_timeout = '5s';
