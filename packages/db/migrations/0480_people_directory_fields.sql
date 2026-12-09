-- Start dates and time zones for directory people, and their Slack identities. Every statement is
-- replay-safe: an earlier migration in the same run may end the batch transaction with an embedded
-- COMMIT, after which a lock-timeout retry replays this file statement by statement.
-- migration-safe: additive only; new nullable columns and new tables the deployed app never reads.
CREATE TABLE IF NOT EXISTS "people_slack_identity" (
	"organization_id" text NOT NULL,
	"slack_team_id" text NOT NULL,
	"email" text NOT NULL,
	"slack_user_id" text NOT NULL,
	"timezone" text,
	CONSTRAINT "people_slack_identity_organization_id_slack_team_id_email_pk" PRIMARY KEY("organization_id","slack_team_id","email")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "people_slack_sync" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"next_refresh_at" timestamp DEFAULT now() NOT NULL,
	"lease_token" text,
	"refreshed_at" timestamp,
	"last_error" text
);
--> statement-breakpoint
ALTER TABLE "people_directory_entry" ADD COLUMN IF NOT EXISTS "start_date" date;--> statement-breakpoint
ALTER TABLE "people_directory_entry" ADD COLUMN IF NOT EXISTS "timezone" text;--> statement-breakpoint
ALTER TABLE "people_directory_stage" ADD COLUMN IF NOT EXISTS "start_date" date;--> statement-breakpoint
ALTER TABLE "people_directory_stage" ADD COLUMN IF NOT EXISTS "timezone" text;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'people_slack_identity_organization_id_organization_id_fk' AND conrelid = 'people_slack_identity'::regclass) THEN
    ALTER TABLE "people_slack_identity" ADD CONSTRAINT "people_slack_identity_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'people_slack_sync_organization_id_organization_id_fk' AND conrelid = 'people_slack_sync'::regclass) THEN
    ALTER TABLE "people_slack_sync" ADD CONSTRAINT "people_slack_sync_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "people_slack_identity_email_idx" ON "people_slack_identity" USING btree ("organization_id","email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "people_slack_sync_due_idx" ON "people_slack_sync" USING btree ("next_refresh_at");
