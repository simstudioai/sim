-- Who decided an access request (SIM-1402): the kind of decider, the organization API key when a
-- key decided it, and the decider's name as it was. Every statement is replay-safe.
-- migration-safe: additive for the deployed app; three nullable columns, and a foreign key and a CHECK added NOT VALID, then validated over all-null columns.
ALTER TABLE "permission_access_request" ADD COLUMN IF NOT EXISTS "decided_by_kind" text;--> statement-breakpoint
ALTER TABLE "permission_access_request" ADD COLUMN IF NOT EXISTS "decided_by_api_key_id" text;--> statement-breakpoint
ALTER TABLE "permission_access_request" ADD COLUMN IF NOT EXISTS "decided_by_name" text;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'permission_access_request_decided_by_api_key_id_organization_api_key_id_fk'
      AND conrelid = 'permission_access_request'::regclass
  ) THEN
    ALTER TABLE "permission_access_request" ADD CONSTRAINT "permission_access_request_decided_by_api_key_id_organization_api_key_id_fk" FOREIGN KEY ("decided_by_api_key_id") REFERENCES "public"."organization_api_key"("id") ON DELETE set null ON UPDATE no action NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'permission_access_request_decided_by_kind_check'
      AND conrelid = 'permission_access_request'::regclass
  ) THEN
    ALTER TABLE "permission_access_request" ADD CONSTRAINT "permission_access_request_decided_by_kind_check" CHECK ("permission_access_request"."decided_by_kind" IS NULL OR "permission_access_request"."decided_by_kind" IN ('user', 'organization_api_key')) NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
-- Validate outside the transaction that added the columns, so it never holds their lock.
COMMIT;
--> statement-breakpoint
ALTER TABLE "permission_access_request" VALIDATE CONSTRAINT "permission_access_request_decided_by_api_key_id_organization_api_key_id_fk";--> statement-breakpoint
ALTER TABLE "permission_access_request" VALIDATE CONSTRAINT "permission_access_request_decided_by_kind_check";
