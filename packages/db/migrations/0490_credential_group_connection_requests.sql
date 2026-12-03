CREATE TABLE "credential_group_connection_request" (
	"id" text PRIMARY KEY NOT NULL,
	"credential_group_id" text NOT NULL,
	"email" text NOT NULL,
	"workspace_id" text NOT NULL,
	"workflow_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "credential_group_connection_request_normalized_email_check" CHECK ("credential_group_connection_request"."email" = lower(btrim("credential_group_connection_request"."email")) AND length("credential_group_connection_request"."email") BETWEEN 3 AND 320)
);
--> statement-breakpoint
CREATE TABLE "credential_group_connection_request_policy" (
	"credential_group_id" text PRIMARY KEY NOT NULL,
	"policy" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "credential_group_connection_request_policy_revision_check" CHECK ("credential_group_connection_request_policy"."revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "credential_group_enrollment" ADD COLUMN "requested_by_workflow_id" text;--> statement-breakpoint
ALTER TABLE "credential_group_enrollment" ADD COLUMN "connection_request_reminders" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "credential_group_connection_request" ADD CONSTRAINT "credential_group_connection_request_credential_group_id_credential_group_id_fk" FOREIGN KEY ("credential_group_id") REFERENCES "public"."credential_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credential_group_connection_request_policy" ADD CONSTRAINT "credential_group_connection_request_policy_credential_group_id_credential_group_id_fk" FOREIGN KEY ("credential_group_id") REFERENCES "public"."credential_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credential_group_connection_request_policy" ADD CONSTRAINT "credential_group_connection_request_policy_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credential_group_connection_request_group_created_at_idx" ON "credential_group_connection_request" USING btree ("credential_group_id","created_at");--> statement-breakpoint
CREATE INDEX "credential_group_connection_request_group_email_created_at_idx" ON "credential_group_connection_request" USING btree ("credential_group_id","email","created_at");