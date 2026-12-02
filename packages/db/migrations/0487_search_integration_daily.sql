-- Creates the per-member, per-integration daily Search counts that organization adoption reads.
-- A new table: nothing reads or writes it before this deploy, so creating it is backward
-- compatible, and old containers draining during cutover simply do not write to it.
CREATE TABLE "organization_search_integration_daily" (
	"organization_id" text NOT NULL,
	"day" date NOT NULL,
	"surface" text NOT NULL,
	"connector_type" text NOT NULL,
	"user_id" text NOT NULL,
	"searches_ok" integer DEFAULT 0 NOT NULL,
	"searches_partial" integer DEFAULT 0 NOT NULL,
	"searches_reconnect" integer DEFAULT 0 NOT NULL,
	"searches_rate_limited" integer DEFAULT 0 NOT NULL,
	"searches_unavailable" integer DEFAULT 0 NOT NULL,
	"searches_timeout" integer DEFAULT 0 NOT NULL,
	"opens" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "organization_search_integration_daily_pk" PRIMARY KEY("organization_id","day","surface","connector_type","user_id"),
	CONSTRAINT "organization_search_integration_daily_surface_check" CHECK ("organization_search_integration_daily"."surface" IN ('assistant', 'agent', 'search', 'search_mcp', 'slack', 'workflows')),
	CONSTRAINT "organization_search_integration_daily_connector_type_check" CHECK ("organization_search_integration_daily"."connector_type" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "organization_search_integration_daily_counts_check" CHECK (LEAST("organization_search_integration_daily"."searches_ok", "organization_search_integration_daily"."searches_partial", "organization_search_integration_daily"."searches_reconnect", "organization_search_integration_daily"."searches_rate_limited", "organization_search_integration_daily"."searches_unavailable", "organization_search_integration_daily"."searches_timeout", "organization_search_integration_daily"."opens") >= 0),
	CONSTRAINT "organization_search_integration_daily_total_check" CHECK ("organization_search_integration_daily"."searches_ok" + "organization_search_integration_daily"."searches_partial" + "organization_search_integration_daily"."searches_reconnect" + "organization_search_integration_daily"."searches_rate_limited" + "organization_search_integration_daily"."searches_unavailable" + "organization_search_integration_daily"."searches_timeout" + "organization_search_integration_daily"."opens" > 0)
);
--> statement-breakpoint
ALTER TABLE "organization_search_integration_daily" ADD CONSTRAINT "organization_search_integration_daily_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_search_integration_daily" ADD CONSTRAINT "organization_search_integration_daily_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "organization_search_integration_daily_day_idx" ON "organization_search_integration_daily" USING btree ("day");--> statement-breakpoint
CREATE INDEX "organization_search_integration_daily_user_idx" ON "organization_search_integration_daily" USING btree ("user_id");