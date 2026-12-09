-- Creates the per-member, per-surface daily activity counts the organization adoption view reads.
-- A new table: nothing reads or writes it before this deploy, so creating it is backward compatible.
CREATE TABLE "organization_member_activity_daily" (
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"day" date NOT NULL,
	"surface" text NOT NULL,
	"event_count" integer NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	CONSTRAINT "organization_member_activity_daily_pk" PRIMARY KEY("organization_id","day","surface","user_id"),
	CONSTRAINT "organization_member_activity_daily_surface_check" CHECK ("organization_member_activity_daily"."surface" IN ('assistant', 'agent', 'search', 'search_mcp', 'slack', 'workflows')),
	CONSTRAINT "organization_member_activity_daily_count_check" CHECK ("organization_member_activity_daily"."event_count" > 0)
);
--> statement-breakpoint
ALTER TABLE "organization_member_activity_daily" ADD CONSTRAINT "organization_member_activity_daily_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_member_activity_daily" ADD CONSTRAINT "organization_member_activity_daily_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "organization_member_activity_daily_day_idx" ON "organization_member_activity_daily" USING btree ("day");--> statement-breakpoint
CREATE INDEX "organization_member_activity_daily_user_idx" ON "organization_member_activity_daily" USING btree ("user_id");
