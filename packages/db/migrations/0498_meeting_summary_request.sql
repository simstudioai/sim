-- Which summary a meeting waits for, and an index of the few meetings waiting for one, which the
-- watchdog reads every minute. The index is built CONCURRENTLY below an embedded COMMIT. Every
-- statement is idempotent so a replay re-runs cleanly; one moves aside only an INVALID index left
-- by a failed build, to be dropped.
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "summary_request_id" text;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('meeting_processing_idx_failed')
      AND (indisvalid OR indrelid <> to_regclass('meeting'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index meeting_processing_idx_failed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('meeting_processing_idx')
      AND indrelid = to_regclass('meeting') AND NOT indisvalid
  ) THEN
    ALTER INDEX "meeting_processing_idx" RENAME TO "meeting_processing_idx_failed";
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "meeting_processing_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "meeting_processing_idx" ON "meeting" USING btree ("id") WHERE "meeting"."status" = 'processing' AND "meeting"."deleted_at" IS NULL;--> statement-breakpoint
SET lock_timeout = '5s';
