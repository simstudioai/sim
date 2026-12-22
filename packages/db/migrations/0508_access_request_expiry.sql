-- Workspace membership requests expire (SIM-1248): when a pending request lapses, and a partial
-- index the expiry sweep reads. Every statement is replay-safe.
-- migration-safe: additive for the deployed app; a nullable column and a new partial index built concurrently.
ALTER TABLE "permission_access_request" ADD COLUMN IF NOT EXISTS "expires_at" timestamp;
--> statement-breakpoint
-- A failed concurrent build leaves an INVALID index that IF NOT EXISTS would skip: move it aside
-- so the build below replaces it.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('permission_access_request_pending_expiry_idx_failed_0508')
      AND (indisvalid OR indrelid <> 'permission_access_request'::regclass)
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index permission_access_request_pending_expiry_idx_failed_0508';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('permission_access_request_pending_expiry_idx')
      AND indrelid = 'permission_access_request'::regclass AND NOT indisvalid
  ) THEN
    ALTER INDEX "permission_access_request_pending_expiry_idx" RENAME TO "permission_access_request_pending_expiry_idx_failed_0508";
  END IF;
END $$;
--> statement-breakpoint
COMMIT;
--> statement-breakpoint
SET lock_timeout = 0;
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "permission_access_request_pending_expiry_idx_failed_0508";
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "permission_access_request_pending_expiry_idx" ON "permission_access_request" USING btree ("expires_at") WHERE "permission_access_request"."status" = 'pending' AND "permission_access_request"."expires_at" IS NOT NULL;
--> statement-breakpoint
SET lock_timeout = '5s';
