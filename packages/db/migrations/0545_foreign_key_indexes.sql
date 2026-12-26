-- Foreign keys whose referencing column had no index of its own (SIM-2049). Deleting a referenced
-- row makes Postgres find its referencing rows to cascade or null them, and without an index that
-- is a full scan of the referencing table for every deleted row. Retention cleanup deletes archived
-- workflows by the thousand, and each one cascades to its deployment versions, which null
-- workflow_deployment_operation.previous_active_version_id and cascade to webhook and
-- workflow_schedule, all without an index.
--
-- Replay-safety: as 0444. These tables take writes, so the builds are CONCURRENTLY, below an
-- embedded COMMIT, and a failure there replays the whole file from the top. A replay moves only an
-- INVALID index left by a failed build aside to be dropped, so a valid one is kept.
DO $$
DECLARE
  target text;
  parent text;
BEGIN
  FOR target, parent IN SELECT * FROM (VALUES
    ('changelog_change_workflow_idx', 'changelog_change'),
    ('changelog_change_deployment_version_idx', 'changelog_change'),
    ('changelog_change_chat_idx', 'changelog_change'),
    ('inbox_task_chat_id_idx', 'mothership_inbox_task'),
    ('pending_draft_credential_id_idx', 'pending_credential_draft'),
    ('resume_queue_paused_execution_idx', 'resume_queue'),
    ('webhook_deployment_version_idx', 'webhook'),
    ('workflow_deployment_operation_prev_active_version_idx', 'workflow_deployment_operation'),
    ('workflow_schedule_deployment_version_idx', 'workflow_schedule'),
    ('workflow_schedule_deployment_operation_idx', 'workflow_schedule')
  ) AS indexes (name, tbl)
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target || '_failed')
        AND (indisvalid OR indrelid <> to_regclass(parent))
    ) THEN
      RAISE EXCEPTION 'Refusing to drop unexpected recovery index %_failed', target;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target)
        AND indrelid = to_regclass(parent) AND NOT indisvalid
    ) THEN
      EXECUTE format('ALTER INDEX %I RENAME TO %I', target, target || '_failed');
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "changelog_change_workflow_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "changelog_change_deployment_version_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "changelog_change_chat_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "inbox_task_chat_id_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "pending_draft_credential_id_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "resume_queue_paused_execution_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "webhook_deployment_version_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workflow_deployment_operation_prev_active_version_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workflow_schedule_deployment_version_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workflow_schedule_deployment_operation_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "changelog_change_workflow_idx" ON "changelog_change" USING btree ("workflow_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "changelog_change_deployment_version_idx" ON "changelog_change" USING btree ("deployment_version_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "changelog_change_chat_idx" ON "changelog_change" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "inbox_task_chat_id_idx" ON "mothership_inbox_task" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "pending_draft_credential_id_idx" ON "pending_credential_draft" USING btree ("credential_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "resume_queue_paused_execution_idx" ON "resume_queue" USING btree ("paused_execution_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "webhook_deployment_version_idx" ON "webhook" USING btree ("deployment_version_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "workflow_deployment_operation_prev_active_version_idx" ON "workflow_deployment_operation" USING btree ("previous_active_version_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "workflow_schedule_deployment_version_idx" ON "workflow_schedule" USING btree ("deployment_version_id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "workflow_schedule_deployment_operation_idx" ON "workflow_schedule" USING btree ("deployment_operation_id");--> statement-breakpoint
SET lock_timeout = '5s';
