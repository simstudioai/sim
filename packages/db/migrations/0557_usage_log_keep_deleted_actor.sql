-- Deleting a user no longer deletes their usage_log rows (SIM-2238): user_id becomes nullable and
-- its foreign key SET NULL, so billed usage and the history behind issued invoices outlive the
-- actor. The foreign key keeps its name, which the billing callback maps to "user not found".
-- credential.created_by gains an index for the workspace handoff that now finds a departing
-- user's shared credentials, and for the user delete's cascade.
--
-- Replay-safety: as 0554. Everything after the embedded COMMIT runs on its own and may replay
-- from the top; a replay moves only an INVALID index left by a failed build aside to be dropped.
DO $$
DECLARE
  target text := 'credential_created_by_idx';
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target || '_failed')
      AND (indisvalid OR indrelid <> to_regclass('credential'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index %_failed', target;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target)
      AND indrelid = to_regclass('credential') AND NOT indisvalid
  ) THEN
    EXECUTE format('ALTER INDEX %I RENAME TO %I', target, target || '_failed');
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
-- A busy table fails fast for migrate.ts to retry rather than queue traffic behind the lock.
SET lock_timeout = '100ms';--> statement-breakpoint
-- The swap is one statement: dropping the old key and adding the new one NOT VALID are
-- catalog-only, so the ACCESS EXCLUSIVE locks it takes on usage_log and "user" last an instant.
-- migration-safe: the dropped key is re-added in this same statement, under its name, as SET NULL.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'usage_log_user_id_user_id_fk'
      AND conrelid = 'usage_log'::regclass
      AND confdeltype <> 'n'
  ) THEN
    ALTER TABLE "usage_log" ALTER COLUMN "user_id" DROP NOT NULL;
    ALTER TABLE "usage_log" DROP CONSTRAINT "usage_log_user_id_user_id_fk";
    ALTER TABLE "usage_log" ADD CONSTRAINT "usage_log_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action NOT VALID;
  END IF;
END $$;--> statement-breakpoint
-- Validation scans usage_log under SHARE UPDATE EXCLUSIVE (and "user" under ROW SHARE), and a
-- concurrent build waits for older transactions; reads and writes wait on neither, so both may
-- wait for their locks as long as they need.
SET lock_timeout = 0;--> statement-breakpoint
ALTER TABLE "usage_log" VALIDATE CONSTRAINT "usage_log_user_id_user_id_fk";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "credential_created_by_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "credential_created_by_idx" ON "credential" USING btree ("created_by");--> statement-breakpoint
SET lock_timeout = '5s';
