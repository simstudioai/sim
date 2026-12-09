-- Indexes for API and cron queries that read far more rows than they return, found in
-- production query statistics:
-- - user_stripe_customer_id_idx: the Stripe checkout webhook resolves its customer's user,
--   which was a sequential scan of "user".
-- - idx_account_on_provider_id_account_id: lookups that fix the provider and match the account
--   id by prefix (one Slack team's bot-token rows) walked the whole (account_id, provider_id) index.
--   text_pattern_ops because the collation is not C, so a LIKE prefix becomes a range scan.
-- - audit_log_action_workspace_idx replaces audit_log_action_idx: an action-filtered listing
--   intersected every row of the action with every row of its workspaces. Action stays the
--   leading column, so action-only reads keep their prefix.
-- - folder_deleted_at_partial_idx replaces folder_deleted_at_idx: as a full index the planner
--   used it for live listings (deleted_at IS NULL) and filtered every live folder; retention
--   sweeps (deleted_at < cutoff) still match the partial one.
-- - paused_executions_due_resume_idx replaces paused_executions_next_resume_at_idx: the old
--   predicate (status = 'paused') did not cover the poll's 'partially_resumed' rows, so the poll
--   read every paused row through the status index.
--
-- Replay-safety: as 0482. Every build is CONCURRENTLY below an embedded COMMIT, a replay moves
-- only an INVALID index left by a failed build aside to be dropped, keeping a valid one, and the
-- replaced indexes are dropped CONCURRENTLY only after their replacements exist.
DO $$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT * FROM (VALUES
      ('user_stripe_customer_id_idx', 'user'),
      ('idx_account_on_provider_id_account_id', 'account'),
      ('audit_log_action_workspace_idx', 'audit_log'),
      ('folder_deleted_at_partial_idx', 'folder'),
      ('paused_executions_due_resume_idx', 'paused_executions')
    ) AS t(index_name, table_name)
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(quote_ident(target.index_name || '_failed'))
        AND (indisvalid OR indrelid <> to_regclass(quote_ident(target.table_name)))
    ) THEN
      RAISE EXCEPTION 'Refusing to drop unexpected recovery index %_failed', target.index_name;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(quote_ident(target.index_name))
        AND indrelid = to_regclass(quote_ident(target.table_name)) AND NOT indisvalid
    ) THEN
      EXECUTE format('ALTER INDEX %I RENAME TO %I', target.index_name, target.index_name || '_failed');
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "user_stripe_customer_id_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "idx_account_on_provider_id_account_id_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "audit_log_action_workspace_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "folder_deleted_at_partial_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "paused_executions_due_resume_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "user_stripe_customer_id_idx" ON "user" USING btree ("stripe_customer_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_account_on_provider_id_account_id" ON "account" USING btree ("provider_id","account_id" text_pattern_ops);--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "audit_log_action_workspace_idx" ON "audit_log" USING btree ("action","workspace_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "folder_deleted_at_partial_idx" ON "folder" USING btree ("deleted_at") WHERE "folder"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "paused_executions_due_resume_idx" ON "paused_executions" USING btree ("next_resume_at") WHERE "paused_executions"."next_resume_at" IS NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "audit_log_action_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "folder_deleted_at_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "paused_executions_next_resume_at_idx";--> statement-breakpoint
SET lock_timeout = '5s';
