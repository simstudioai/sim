-- Two replays the database now refuses (SIM-2237).
--
-- `credit_purchase_grant` records each Stripe credit-purchase invoice in the transaction that adds
-- its credit, so a retried webhook adds nothing once the first delivery committed.
--
-- `mothership_inbox_task` becomes unique per workspace and email message id, so two concurrent
-- deliveries of one email create one task. Message ids are shared by every recipient of a mail,
-- so the rule is per workspace, not global. The unique index also serves the route's lookup, so
-- the single-column index it replaces goes.
--
-- Replay-safety: as 0554. `mothership_inbox_task` takes writes, so the build is CONCURRENTLY,
-- below an embedded COMMIT, and a failure there replays the whole file from the top. A replay
-- moves only an INVALID index left by a failed build aside to be dropped, so a valid one is kept.
CREATE TABLE IF NOT EXISTS "credit_purchase_grant" (
	"stripe_invoice_id" text PRIMARY KEY NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"amount" numeric NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$
DECLARE
  target text := 'inbox_task_ws_email_msg_id_unique';
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target || '_failed')
      AND (indisvalid OR indrelid <> to_regclass('mothership_inbox_task'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index %_failed', target;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target)
      AND indrelid = to_regclass('mothership_inbox_task') AND NOT indisvalid
  ) THEN
    EXECUTE format('ALTER INDEX %I RENAME TO %I', target, target || '_failed');
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "inbox_task_ws_email_msg_id_unique_failed";--> statement-breakpoint
-- A database that already holds one email twice in a workspace (a redelivered bounce was recorded
-- again, or two deliveries raced) keeps every row: all but the oldest lose their message id, which
-- only the duplicate check reads (`agentmail_message_id` still holds it). It touches only such
-- duplicates, so it is a no-op where there are none. A row the still-running old release adds meanwhile fails the
-- build, and the replay clears it here.
UPDATE "mothership_inbox_task" AS "later"
SET "email_message_id" = NULL
WHERE "later"."email_message_id" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "mothership_inbox_task" AS "earlier"
    WHERE "earlier"."workspace_id" = "later"."workspace_id"
      AND "earlier"."email_message_id" = "later"."email_message_id"
      AND ("earlier"."created_at", "earlier"."id") < ("later"."created_at", "later"."id")
  );--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "inbox_task_ws_email_msg_id_unique" ON "mothership_inbox_task" USING btree ("workspace_id","email_message_id");--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "inbox_task_email_msg_id_idx";--> statement-breakpoint
SET lock_timeout = '5s';
