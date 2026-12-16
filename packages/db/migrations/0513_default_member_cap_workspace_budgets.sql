-- Organization default member credit cap, the explicit per-member "no cap" override, and workspace
-- credit budgets (SIM-1156). The deployed app never reads the new table or columns; the budget
-- table and the usage_log stamp are written only by a later release.
--
-- `organization_member_usage_limit.usage_limit` becomes nullable: a row with a null limit is the
-- explicit "no cap" override, while an absent row follows the organization default. This release
-- only teaches every reader that a null limit means no cap; nothing writes one until a later
-- release, after this one has fully replaced the apps that read a null limit as $0.
--
-- An earlier migration in the same deploy may COMMIT the runner's batch transaction, so this one
-- opens its own, and every statement is replay-safe in case the runner stops after the COMMIT and
-- before journaling.
-- migration-safe: additive for the deployed app; one new table, two nullable columns, a dropped NOT NULL that nothing writes null into yet, and two partial indexes built concurrently.
-- usage_log gets its own short transaction, so its ACCESS EXCLUSIVE lock is released before the
-- statements below wait for locks on workspace, organization, user and the member cap table (as in
-- 0220 and 0222). If the runner's batch transaction is still open, this BEGIN only warns and the
-- COMMIT ends that batch, committing earlier pending files with their journal entries.
BEGIN;--> statement-breakpoint
ALTER TABLE "usage_log" ADD COLUMN IF NOT EXISTS "budget_workspace_id" text;--> statement-breakpoint
COMMIT;--> statement-breakpoint
BEGIN;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workspace_usage_budget" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"usage_limit" numeric NOT NULL,
	"period" text DEFAULT 'month' NOT NULL,
	"set_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_usage_budget_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "workspace_usage_budget_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "workspace_usage_budget_set_by_user_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "workspace_usage_budget_period_check" CHECK ("workspace_usage_budget"."period" = 'month')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workspace_usage_budget_organization_id_idx" ON "workspace_usage_budget" USING btree ("organization_id");--> statement-breakpoint
ALTER TABLE "organization_member_usage_limit" ALTER COLUMN "usage_limit" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "default_member_usage_limit" numeric;--> statement-breakpoint
-- Concurrent builds on usage_log follow 0441 and 0446; migrate.ts sets no statement timeout.
-- A failed concurrent build leaves an INVALID index that IF NOT EXISTS would skip: move it aside
-- so the builds below replace it.
DO $$
DECLARE
  index_name text;
BEGIN
  FOREACH index_name IN ARRAY ARRAY['usage_log_budget_workspace_created_at_idx', 'usage_log_budget_member_period_idx'] LOOP
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(index_name || '_failed_0513')
        AND (indisvalid OR indrelid <> 'usage_log'::regclass)
    ) THEN
      RAISE EXCEPTION 'Refusing to drop unexpected recovery index %', index_name || '_failed_0513';
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(index_name)
        AND indrelid = 'usage_log'::regclass AND NOT indisvalid
    ) THEN
      EXECUTE format('ALTER INDEX %I RENAME TO %I', index_name, index_name || '_failed_0513');
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
COMMIT;
--> statement-breakpoint
SET lock_timeout = 0;
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "usage_log_budget_workspace_created_at_idx_failed_0513";
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "usage_log_budget_member_period_idx_failed_0513";
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "usage_log_budget_workspace_created_at_idx" ON "usage_log" USING btree ("budget_workspace_id","billing_entity_id","created_at","cost") WHERE "usage_log"."budget_workspace_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "usage_log_budget_member_period_idx" ON "usage_log" USING btree ("billing_entity_id","user_id","billing_period_start","billing_period_end","created_at","cost") WHERE "usage_log"."budget_workspace_id" IS NOT NULL;
--> statement-breakpoint
SET lock_timeout = '5s';
