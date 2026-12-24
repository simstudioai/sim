-- Every statement is replay-safe and commits on its own, so no two locks on mcp_servers are held
-- together. The deployed app needs neither new table and never writes a `custom` connector.
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "mcp_servers_credential_group_built_in_connector_unique" ON "mcp_servers" USING btree ("credential_group_id","managed_connector_id") WHERE "mcp_servers"."credential_group_id" IS NOT NULL AND "mcp_servers"."managed_connector_id" IS NOT NULL AND "mcp_servers"."managed_connector_id" <> 'custom' AND "mcp_servers"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "mcp_servers_id_organization_connector_unique" ON "mcp_servers" USING btree ("id","organization_id","managed_connector_id");--> statement-breakpoint
-- The built-in index above already enforces one live server per built-in connector.
DROP INDEX CONCURRENTLY IF EXISTS "mcp_servers_credential_group_managed_connector_unique";--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_mcp_source" (
	"id" text PRIMARY KEY NOT NULL,
	"mcp_server_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"managed_connector_id" text DEFAULT 'custom' NOT NULL,
	"authorization_server" text,
	"setup_completed_at" timestamp,
	"search_setup" jsonb,
	"search_setup_revision" integer DEFAULT 0 NOT NULL,
	"search_setup_broken_at" timestamp,
	"search_setup_broken_reason" text,
	"last_tool_revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "organization_mcp_source_connector_check" CHECK ("organization_mcp_source"."managed_connector_id" = 'custom'),
	CONSTRAINT "organization_mcp_source_setup_check" CHECK ("organization_mcp_source"."setup_completed_at" IS NULL OR "organization_mcp_source"."authorization_server" IS NOT NULL),
	CONSTRAINT "organization_mcp_source_search_setup_check" CHECK ("organization_mcp_source"."search_setup_revision" >= 0 AND ("organization_mcp_source"."search_setup" IS NULL OR "organization_mcp_source"."search_setup_revision" > 0)),
	CONSTRAINT "organization_mcp_source_broken_check" CHECK (("organization_mcp_source"."search_setup_broken_at" IS NULL) = ("organization_mcp_source"."search_setup_broken_reason" IS NULL) AND ("organization_mcp_source"."search_setup_broken_at" IS NULL OR "organization_mcp_source"."search_setup" IS NOT NULL) AND ("organization_mcp_source"."search_setup_broken_reason" IS NULL OR "organization_mcp_source"."search_setup_broken_reason" IN ('input_rejected', 'result_fields_missing'))),
	CONSTRAINT "organization_mcp_source_tool_revision_check" CHECK ("organization_mcp_source"."last_tool_revision" >= 0)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_mcp_tool" (
	"source_id" text NOT NULL,
	"name" text NOT NULL,
	"effect" text,
	"default_policy" text,
	"revision" integer DEFAULT 0 NOT NULL,
	"definition_hash" text,
	"declared_read_only" boolean,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "organization_mcp_tool_source_id_name_pk" PRIMARY KEY("source_id","name"),
	CONSTRAINT "organization_mcp_tool_name_check" CHECK (char_length("organization_mcp_tool"."name") BETWEEN 1 AND 128),
	CONSTRAINT "organization_mcp_tool_values_check" CHECK (("organization_mcp_tool"."effect" IS NULL OR "organization_mcp_tool"."effect" IN ('read', 'write')) AND ("organization_mcp_tool"."default_policy" IS NULL OR "organization_mcp_tool"."default_policy" IN ('allow', 'ask', 'block'))),
	CONSTRAINT "organization_mcp_tool_sorted_check" CHECK ("organization_mcp_tool"."revision" >= 0 AND num_nonnulls("organization_mcp_tool"."effect", "organization_mcp_tool"."default_policy", "organization_mcp_tool"."definition_hash") = CASE WHEN "organization_mcp_tool"."revision" > 0 THEN 3 ELSE 0 END)
);--> statement-breakpoint
-- These two briefly lock mcp_servers: fail fast for migrate.ts to retry.
SET lock_timeout = '100ms';--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'mcp_servers_id_organization_connector_unique' AND conrelid = 'mcp_servers'::regclass
  ) THEN
    ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_id_organization_connector_unique" UNIQUE USING INDEX "mcp_servers_id_organization_connector_unique";
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'organization_mcp_source_server_fk' AND conrelid = 'organization_mcp_source'::regclass
  ) THEN
    ALTER TABLE "organization_mcp_source" ADD CONSTRAINT "organization_mcp_source_server_fk" FOREIGN KEY ("mcp_server_id","organization_id","managed_connector_id") REFERENCES "public"."mcp_servers"("id","organization_id","managed_connector_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'organization_mcp_tool_source_id_organization_mcp_source_id_fk' AND conrelid = 'organization_mcp_tool'::regclass
  ) THEN
    ALTER TABLE "organization_mcp_tool" ADD CONSTRAINT "organization_mcp_tool_source_id_organization_mcp_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."organization_mcp_source"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "organization_mcp_source_server_unique" ON "organization_mcp_source" USING btree ("mcp_server_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_mcp_source_organization_idx" ON "organization_mcp_source" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "organization_mcp_tool_revision_unique" ON "organization_mcp_tool" USING btree ("source_id","revision") WHERE "organization_mcp_tool"."revision" > 0;--> statement-breakpoint
SET lock_timeout = '5s';
