-- Invitation bearer links move to their own table so issuing one never invalidates another.
-- credential_group_enrollment.invitation_token_hash becomes nullable: the app no longer reads or
-- writes it, and a later contract migration drops it. Every statement is idempotent: a replay
-- after an earlier migration's embedded COMMIT re-runs this file in autocommit.
--
-- Two enrollment columns for workflow connection requests (the requesting workflow and
-- integration) and its reminder count.
ALTER TABLE "credential_group_enrollment" ADD COLUMN IF NOT EXISTS "requested_by_workflow_id" text;--> statement-breakpoint
ALTER TABLE "credential_group_enrollment" ADD COLUMN IF NOT EXISTS "requested_provider_id" text;--> statement-breakpoint
ALTER TABLE "credential_group_enrollment" ADD COLUMN IF NOT EXISTS "connection_request_reminders" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."credential_group_enrollment_link_purpose" AS ENUM('email', 'self', 'connect');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "credential_group_enrollment_link" (
	"id" text PRIMARY KEY NOT NULL,
	"enrollment_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"purpose" "credential_group_enrollment_link_purpose" NOT NULL,
	"option_id" text,
	"expires_at" timestamp NOT NULL,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "credential_group_enrollment_link_enrollment_id_credential_group_enrollment_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."credential_group_enrollment"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "credential_group_enrollment_link_token_hash_length_check" CHECK (length("credential_group_enrollment_link"."token_hash") = 64)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "credential_group_enrollment_link_token_hash_unique" ON "credential_group_enrollment_link" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credential_group_enrollment_link_enrollment_id_idx" ON "credential_group_enrollment_link" USING btree ("enrollment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credential_group_enrollment_link_session_expires_at_idx" ON "credential_group_enrollment_link" USING btree ("expires_at") WHERE "credential_group_enrollment_link"."purpose" in ('self', 'connect');--> statement-breakpoint
-- Backfill: each existing enrollment's current invitation becomes its first link, revoked when
-- the enrollment is. One row per enrollment (a small table), and ON CONFLICT on the unique token
-- hash makes a replay a no-op.
INSERT INTO "credential_group_enrollment_link" ("id", "enrollment_id", "token_hash", "purpose", "expires_at", "revoked_at", "created_at")
SELECT
	gen_random_uuid()::text,
	e."id",
	e."invitation_token_hash",
	'email',
	e."invitation_expires_at",
	COALESCE(e."revoked_at", CASE WHEN e."status" = 'revoked' THEN now() END),
	e."invited_at"
FROM "credential_group_enrollment" e
WHERE e."invitation_token_hash" IS NOT NULL
ON CONFLICT ("token_hash") DO NOTHING;
--> statement-breakpoint
ALTER TABLE "credential_group_enrollment" ALTER COLUMN "invitation_token_hash" DROP NOT NULL;--> statement-breakpoint
-- Workflow connection requests: a request log the daily cap counts and the admin's request
-- policy (the enrollment columns are added at the top of this file).
CREATE TABLE IF NOT EXISTS "credential_group_connection_request" (
	"id" text PRIMARY KEY NOT NULL,
	"credential_group_id" text NOT NULL,
	"email" text NOT NULL,
	"workspace_id" text NOT NULL,
	"workflow_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "credential_group_connection_request_normalized_email_check" CHECK ("credential_group_connection_request"."email" = lower(btrim("credential_group_connection_request"."email")) AND length("credential_group_connection_request"."email") BETWEEN 3 AND 320)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "credential_group_connection_request_policy" (
	"credential_group_id" text PRIMARY KEY NOT NULL,
	"policy" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "credential_group_connection_request_policy_revision_check" CHECK ("credential_group_connection_request_policy"."revision" >= 1)
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "credential_group_connection_request" ADD CONSTRAINT "credential_group_connection_request_credential_group_id_credential_group_id_fk" FOREIGN KEY ("credential_group_id") REFERENCES "public"."credential_group"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "credential_group_connection_request_policy" ADD CONSTRAINT "credential_group_connection_request_policy_credential_group_id_credential_group_id_fk" FOREIGN KEY ("credential_group_id") REFERENCES "public"."credential_group"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "credential_group_connection_request_policy" ADD CONSTRAINT "credential_group_connection_request_policy_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credential_group_connection_request_group_created_at_idx" ON "credential_group_connection_request" USING btree ("credential_group_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credential_group_connection_request_group_email_created_at_idx" ON "credential_group_connection_request" USING btree ("credential_group_id","email","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credential_group_connection_request_created_at_idx" ON "credential_group_connection_request" USING btree ("created_at");
