-- An organization's audit log is read by the organization stored with each entry (SIM-1844).
-- Every server of the deployed release stores it on write; script migration
-- 0043_fill_audit_organizations fills the entries written before that release.
--
-- The indexes hold an organization's entries in the order they are read, over all actions and
-- within one, and those of one actor and one resource, so a page is a keyset scan that stops when
-- it is full. The first also gives 0043 the entries without an organization, in the same order. The
-- actor and resource ones replace audit_log_actor_created_idx and audit_log_resource_idx, which
-- hold no such order; those are dropped later, since the previous release still reads them.
--
-- Replay-safety: as 0444. A replay moves only an INVALID index left by a failed build aside to be
-- dropped.
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'audit_log_organization_created_at_id_idx',
    'audit_log_organization_action_created_at_id_idx',
    'audit_log_actor_created_at_id_idx',
    'audit_log_resource_created_at_id_idx'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target || '_failed')
        AND (indisvalid OR indrelid <> to_regclass('audit_log'))
    ) THEN
      RAISE EXCEPTION 'Refusing to drop unexpected recovery index %_failed', target;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(target)
        AND indrelid = to_regclass('audit_log') AND NOT indisvalid
    ) THEN
      EXECUTE format('ALTER INDEX %I RENAME TO %I', target, target || '_failed');
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "audit_log_organization_created_at_id_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "audit_log_organization_action_created_at_id_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "audit_log_actor_created_at_id_idx_failed";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "audit_log_resource_created_at_id_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "audit_log_organization_created_at_id_idx" ON "audit_log" USING btree ("organization_id",date_trunc('milliseconds', "created_at"),"id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "audit_log_organization_action_created_at_id_idx" ON "audit_log" USING btree ("organization_id","action",date_trunc('milliseconds', "created_at"),"id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "audit_log_actor_created_at_id_idx" ON "audit_log" USING btree ("actor_id",date_trunc('milliseconds', "created_at"),"id");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "audit_log_resource_created_at_id_idx" ON "audit_log" USING btree ("resource_id",date_trunc('milliseconds', "created_at"),"id");--> statement-breakpoint
SET lock_timeout = '5s';
