-- Organization-managed workspaces (SIM-1245): marks a workspace an organization created through the
-- API, with the caller's request reference, unique within the organization. Every statement is
-- replay-safe.
-- migration-safe: additive for the deployed app; a defaulted boolean, two nullable columns, and a new partial unique index built concurrently over a column that is null on every existing row.
ALTER TABLE "workspace" ADD COLUMN IF NOT EXISTS "managed_by_organization" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN IF NOT EXISTS "external_ref" text;
--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN IF NOT EXISTS "external_request_fingerprint" text;
--> statement-breakpoint
-- A failed concurrent build leaves an INVALID index that IF NOT EXISTS would skip: move it aside
-- so the build below replaces it.
DO $$
DECLARE recovery_name text := 'workspace_organization_external_ref_unique_failed_0506';
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(recovery_name)
      AND (indisvalid OR indrelid <> 'workspace'::regclass)
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index %', recovery_name;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('workspace_organization_external_ref_unique')
      AND indrelid = 'workspace'::regclass AND NOT indisvalid
  ) THEN
    EXECUTE format('ALTER INDEX %I RENAME TO %I', 'workspace_organization_external_ref_unique', recovery_name);
  END IF;
END $$;
--> statement-breakpoint
COMMIT;
--> statement-breakpoint
SET lock_timeout = 0;
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "workspace_organization_external_ref_unique_failed_0506";
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "workspace_organization_external_ref_unique" ON "workspace" USING btree ("organization_id","external_ref") WHERE "workspace"."external_ref" IS NOT NULL;
--> statement-breakpoint
SET lock_timeout = '5s';
