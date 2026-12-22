-- Until when a disconnected connector's hidden documents can be restored (SIM-1250).
--
-- Replay-safety: the index build is CONCURRENTLY, below an embedded COMMIT, and a failure there
-- replays the whole file from the top, so the column add is idempotent. A failed concurrent build
-- leaves an INVALID index that IF NOT EXISTS would keep: the replay moves only that one aside to be
-- dropped, so a valid index built by an earlier attempt is kept as is.
ALTER TABLE "knowledge_connector" ADD COLUMN IF NOT EXISTS "restorable_until" timestamp (3);--> statement-breakpoint
-- migration-safe: one partial index built concurrently on knowledge_connector; additive, and the deployed app neither reads nor depends on it.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('kc_restorable_until_partial_idx_failed_0516')
      AND (indisvalid OR indrelid <> to_regclass('knowledge_connector'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index kc_restorable_until_partial_idx_failed_0516';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('kc_restorable_until_partial_idx')
      AND indrelid = to_regclass('knowledge_connector') AND NOT indisvalid
  ) THEN
    ALTER INDEX "kc_restorable_until_partial_idx" RENAME TO "kc_restorable_until_partial_idx_failed_0516";
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "kc_restorable_until_partial_idx_failed_0516";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "kc_restorable_until_partial_idx" ON "knowledge_connector" USING btree ("restorable_until") WHERE "knowledge_connector"."restorable_until" IS NOT NULL;--> statement-breakpoint
SET lock_timeout = '5s';
