-- Every statement is replay-safe and commits on its own, so the ACCESS EXCLUSIVE lock is never held
-- across them. Existing grants, and grants the previous release writes, are for people; existing requests,
-- and requests the previous release files, are for the requester.
COMMIT;--> statement-breakpoint
-- A busy table fails fast for migrate.ts to retry rather than queue traffic behind the lock.
SET lock_timeout = '100ms';--> statement-breakpoint
ALTER TABLE "access_grant" ADD COLUMN IF NOT EXISTS "audience" text DEFAULT 'people' NOT NULL;--> statement-breakpoint
ALTER TABLE "access_grant" ADD COLUMN IF NOT EXISTS "from_requests" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "permission_access_request" ADD COLUMN IF NOT EXISTS "requested_for" text DEFAULT 'requester' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'access_grant_audience_check' AND conrelid = 'access_grant'::regclass
  ) THEN
    ALTER TABLE "access_grant" ADD CONSTRAINT "access_grant_audience_check" CHECK ("access_grant"."audience" IN ('people', 'workspaces')) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'access_grant_workspaces_audience_check' AND conrelid = 'access_grant'::regclass
  ) THEN
    ALTER TABLE "access_grant" ADD CONSTRAINT "access_grant_workspaces_audience_check" CHECK ("access_grant"."audience" <> 'workspaces' OR (NOT "access_grant"."applies_everywhere" AND "access_grant"."personal_user_id" IS NULL)) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'permission_access_request_requested_for_check' AND conrelid = 'permission_access_request'::regclass
  ) THEN
    ALTER TABLE "permission_access_request" ADD CONSTRAINT "permission_access_request_requested_for_check" CHECK ("permission_access_request"."requested_for" IN ('requester', 'requester_everywhere', 'workspace')) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "access_grant" VALIDATE CONSTRAINT "access_grant_audience_check";--> statement-breakpoint
ALTER TABLE "access_grant" VALIDATE CONSTRAINT "access_grant_workspaces_audience_check";--> statement-breakpoint
ALTER TABLE "permission_access_request" VALIDATE CONSTRAINT "permission_access_request_requested_for_check";--> statement-breakpoint
SET lock_timeout = '5s';
