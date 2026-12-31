CREATE TABLE "retired_workspace_item_outcome" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"source_workspace_id" text NOT NULL,
	"retired_at" timestamp NOT NULL,
	"item_kind" text NOT NULL,
	"item_id" text NOT NULL,
	"parent_item_id" text,
	"item_name" text NOT NULL,
	"item_created_at" timestamp NOT NULL,
	"item_last_used_at" timestamp,
	"item_usage" text NOT NULL,
	"details" jsonb NOT NULL,
	"outcome" text NOT NULL,
	"target_workspace_id" text,
	"actor_kind" text NOT NULL,
	"actor_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "retired_workspace_item_outcome_item_kind_check" CHECK ("retired_workspace_item_outcome"."item_kind" in ('workflow', 'schedule', 'deployment', 'knowledge_base', 'table', 'file')),
	CONSTRAINT "retired_workspace_item_outcome_outcome_check" CHECK ("retired_workspace_item_outcome"."outcome" in ('moved', 'deleted')),
	CONSTRAINT "retired_workspace_item_outcome_actor_check" CHECK (("retired_workspace_item_outcome"."actor_kind" = 'system' and "retired_workspace_item_outcome"."actor_id" is null) or ("retired_workspace_item_outcome"."actor_kind" in ('user', 'organization_api_key') and "retired_workspace_item_outcome"."actor_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "retired_workspace_item_outcome" ADD CONSTRAINT "retired_workspace_item_outcome_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retired_workspace_item_outcome" ADD CONSTRAINT "retired_workspace_item_outcome_target_workspace_id_workspace_id_fk" FOREIGN KEY ("target_workspace_id") REFERENCES "public"."workspace"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "retired_workspace_item_outcome_item_unique" ON "retired_workspace_item_outcome" USING btree ("source_workspace_id","retired_at","item_kind","item_id");--> statement-breakpoint
CREATE INDEX "retired_workspace_item_outcome_organization_idx" ON "retired_workspace_item_outcome" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "retired_workspace_item_outcome_target_idx" ON "retired_workspace_item_outcome" USING btree ("target_workspace_id") WHERE "retired_workspace_item_outcome"."target_workspace_id" IS NOT NULL;