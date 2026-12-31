-- Access requests filed on a member's behalf (SIM-1261): who filed the request and the filer's own
-- record of it. Every statement is replay-safe.
-- migration-safe: additive for the deployed app; five nullable columns, and two foreign keys and a CHECK added NOT VALID, then validated over all-null columns.
ALTER TABLE "permission_access_request" ADD COLUMN IF NOT EXISTS "filed_by_kind" text;--> statement-breakpoint
ALTER TABLE "permission_access_request" ADD COLUMN IF NOT EXISTS "filed_by_user_id" text;--> statement-breakpoint
ALTER TABLE "permission_access_request" ADD COLUMN IF NOT EXISTS "filed_by_api_key_id" text;--> statement-breakpoint
ALTER TABLE "permission_access_request" ADD COLUMN IF NOT EXISTS "filed_by_name" text;--> statement-breakpoint
ALTER TABLE "permission_access_request" ADD COLUMN IF NOT EXISTS "request_context" jsonb;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'permission_access_request_filed_by_user_id_user_id_fk'
      AND conrelid = 'permission_access_request'::regclass
  ) THEN
    ALTER TABLE "permission_access_request" ADD CONSTRAINT "permission_access_request_filed_by_user_id_user_id_fk" FOREIGN KEY ("filed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'permission_access_request_filed_by_api_key_id_organization_api_key_id_fk'
      AND conrelid = 'permission_access_request'::regclass
  ) THEN
    ALTER TABLE "permission_access_request" ADD CONSTRAINT "permission_access_request_filed_by_api_key_id_organization_api_key_id_fk" FOREIGN KEY ("filed_by_api_key_id") REFERENCES "public"."organization_api_key"("id") ON DELETE set null ON UPDATE no action NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'permission_access_request_filed_by_kind_check'
      AND conrelid = 'permission_access_request'::regclass
  ) THEN
    ALTER TABLE "permission_access_request" ADD CONSTRAINT "permission_access_request_filed_by_kind_check" CHECK ("permission_access_request"."filed_by_kind" IS NULL OR "permission_access_request"."filed_by_kind" IN ('user', 'organization_api_key')) NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
-- Validate outside the transaction that added the columns, so it never holds their lock.
COMMIT;
--> statement-breakpoint
ALTER TABLE "permission_access_request" VALIDATE CONSTRAINT "permission_access_request_filed_by_user_id_user_id_fk";--> statement-breakpoint
ALTER TABLE "permission_access_request" VALIDATE CONSTRAINT "permission_access_request_filed_by_api_key_id_organization_api_key_id_fk";--> statement-breakpoint
ALTER TABLE "permission_access_request" VALIDATE CONSTRAINT "permission_access_request_filed_by_kind_check";
