CREATE TABLE "access_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"reason" text NOT NULL,
	"applies_everywhere" boolean NOT NULL,
	"personal_user_id" text,
	"ends_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access_grant_directory_group" (
	"grant_id" text PRIMARY KEY NOT NULL,
	"scim_group_id" text NOT NULL,
	"added_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access_grant_item" (
	"id" text PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"target_key" text NOT NULL,
	"included_for_key" text,
	"parent_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access_grant_member" (
	"id" text PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"ends_at" timestamp,
	"added_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access_grant_scope" (
	"id" text PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "access_grant" ADD CONSTRAINT "access_grant_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant" ADD CONSTRAINT "access_grant_personal_user_id_user_id_fk" FOREIGN KEY ("personal_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant" ADD CONSTRAINT "access_grant_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_directory_group" ADD CONSTRAINT "access_grant_directory_group_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."access_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_directory_group" ADD CONSTRAINT "access_grant_directory_group_scim_group_id_scim_group_id_fk" FOREIGN KEY ("scim_group_id") REFERENCES "public"."scim_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_directory_group" ADD CONSTRAINT "access_grant_directory_group_added_by_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_item" ADD CONSTRAINT "access_grant_item_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."access_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_member" ADD CONSTRAINT "access_grant_member_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."access_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_member" ADD CONSTRAINT "access_grant_member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_member" ADD CONSTRAINT "access_grant_member_added_by_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_scope" ADD CONSTRAINT "access_grant_scope_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."access_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_scope" ADD CONSTRAINT "access_grant_scope_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "access_grant_organization_name_unique" ON "access_grant" USING btree ("organization_id","name");--> statement-breakpoint
CREATE INDEX "access_grant_personal_user_idx" ON "access_grant" USING btree ("organization_id","personal_user_id") WHERE personal_user_id is not null;--> statement-breakpoint
CREATE INDEX "access_grant_directory_group_scim_group_idx" ON "access_grant_directory_group" USING btree ("scim_group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "access_grant_item_grant_target_unique" ON "access_grant_item" USING btree ("grant_id","target_key");--> statement-breakpoint
CREATE UNIQUE INDEX "access_grant_member_grant_user_unique" ON "access_grant_member" USING btree ("grant_id","user_id");--> statement-breakpoint
CREATE INDEX "access_grant_member_user_idx" ON "access_grant_member" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "access_grant_scope_grant_workspace_unique" ON "access_grant_scope" USING btree ("grant_id","workspace_id");--> statement-breakpoint
CREATE INDEX "access_grant_scope_workspace_idx" ON "access_grant_scope" USING btree ("workspace_id");