-- Per-account directory sync issues. A staged account the source returned unusable now keeps a row
-- with its issue instead of failing the run, accounts may share an email (Okta requires unique
-- logins, not unique emails), and each publish records the accounts it skipped, kept or changed.
--
-- Rollout: the deployed app keeps writing stage rows with an email and no login or issue, which the
-- nullable columns and the check accept. Without the unique email index it no longer fails a run on
-- a shared email; entries have no unique email constraint, and the next publish by the new code
-- settles the shared email. Every statement is replay-safe.
-- migration-safe: additive for the deployed app; new nullable columns, a new table, a relaxed NOT NULL and a check it always satisfies, and the unique run/email index swapped for a non-unique one it never relies on.
CREATE TABLE IF NOT EXISTS "people_directory_issue" (
	"organization_id" text NOT NULL,
	"external_id" text NOT NULL,
	"kind" text NOT NULL,
	"email" text,
	"login" text,
	"name" text NOT NULL,
	"title" text,
	"fields" text[],
	"resolution" text,
	"kept_previous" boolean DEFAULT false NOT NULL,
	"since" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "people_directory_issue_organization_id_external_id_kind_pk" PRIMARY KEY("organization_id","external_id","kind")
);
--> statement-breakpoint
ALTER TABLE "people_directory_stage" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "people_directory_stage" ADD COLUMN IF NOT EXISTS "login" text;--> statement-breakpoint
ALTER TABLE "people_directory_stage" ADD COLUMN IF NOT EXISTS "issue" text;--> statement-breakpoint
ALTER TABLE "people_directory_stage" ADD COLUMN IF NOT EXISTS "issue_fields" text[];--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'people_directory_issue_organization_id_people_directory_sync_organization_id_fk' AND conrelid = 'people_directory_issue'::regclass) THEN
    ALTER TABLE "people_directory_issue" ADD CONSTRAINT "people_directory_issue_organization_id_people_directory_sync_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."people_directory_sync"("organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'people_directory_stage_email_check' AND conrelid = 'people_directory_stage'::regclass) THEN
    ALTER TABLE "people_directory_stage" ADD CONSTRAINT "people_directory_stage_email_check" CHECK ("people_directory_stage"."email" IS NOT NULL OR "people_directory_stage"."issue" IS NOT NULL) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
-- The non-unique run/email index is built before the unique one goes, so publication never loses
-- its email lookup. A replay moves only an INVALID index left by a failed build aside to be
-- dropped, keeping a valid one.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('people_directory_stage_run_email_idx_failed')
      AND (indisvalid OR indrelid <> to_regclass('people_directory_stage'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index people_directory_stage_run_email_idx_failed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('people_directory_stage_run_email_idx')
      AND indrelid = to_regclass('people_directory_stage') AND NOT indisvalid
  ) THEN
    ALTER INDEX "people_directory_stage_run_email_idx" RENAME TO "people_directory_stage_run_email_idx_failed";
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "people_directory_stage_run_email_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "people_directory_stage_run_email_idx" ON "people_directory_stage" USING btree ("organization_id","run_id","email");--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "people_directory_stage_email_idx";--> statement-breakpoint
SET lock_timeout = '5s';--> statement-breakpoint
-- Every existing row has an email, so validation only confirms it; it blocks no reads or writes.
ALTER TABLE "people_directory_stage" VALIDATE CONSTRAINT "people_directory_stage_email_check";
