CREATE TABLE IF NOT EXISTS "assistant_source_account" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text,
	"credential_id" text,
	"provider" text NOT NULL,
	"account_token" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"epoch" text NOT NULL,
	"next_sync_at" timestamp DEFAULT now() NOT NULL,
	"confirmed_at" timestamp,
	"sync_state" jsonb,
	"held_run_id" text,
	"lease_token" text,
	"lease_expires_at" timestamp,
	"last_used_at" timestamp,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "assistant_source_item" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"provider" text NOT NULL,
	"tenant" text NOT NULL,
	"type" text NOT NULL,
	"external_id" text NOT NULL,
	"parent_type" text,
	"parent_external_id" text,
	"name" text NOT NULL,
	"meta" jsonb,
	"version" text NOT NULL,
	"is_document" boolean NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"refresh_at" timestamp,
	"progress" jsonb,
	"delivered_version" text,
	"delivered_access" text,
	"delivered_parts" integer DEFAULT 0 NOT NULL,
	"parts_left" boolean DEFAULT false NOT NULL,
	"lease_token" text,
	"lease_expires_at" timestamp,
	"requested_while_held" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"refusals" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Every listing stamps the rows it saw again, which fits in place while pages keep some room.
CREATE TABLE IF NOT EXISTS "assistant_source_observation" (
	"item_id" text NOT NULL,
	"account_id" text NOT NULL,
	"run_id" text NOT NULL,
	CONSTRAINT "assistant_source_observation_item_id_account_id_pk" PRIMARY KEY("item_id","account_id")
) WITH (fillfactor = 70);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'assistant_source_account_organization_id_organization_id_fk' AND conrelid = 'assistant_source_account'::regclass
  ) THEN
    ALTER TABLE "assistant_source_account" ADD CONSTRAINT "assistant_source_account_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'assistant_source_account_user_id_user_id_fk' AND conrelid = 'assistant_source_account'::regclass
  ) THEN
    ALTER TABLE "assistant_source_account" ADD CONSTRAINT "assistant_source_account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'assistant_source_account_credential_id_credential_id_fk' AND conrelid = 'assistant_source_account'::regclass
  ) THEN
    ALTER TABLE "assistant_source_account" ADD CONSTRAINT "assistant_source_account_credential_id_credential_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."credential"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'assistant_source_item_organization_id_organization_id_fk' AND conrelid = 'assistant_source_item'::regclass
  ) THEN
    ALTER TABLE "assistant_source_item" ADD CONSTRAINT "assistant_source_item_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'assistant_source_observation_item_id_assistant_source_item_id_fk' AND conrelid = 'assistant_source_observation'::regclass
  ) THEN
    ALTER TABLE "assistant_source_observation" ADD CONSTRAINT "assistant_source_observation_item_id_assistant_source_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."assistant_source_item"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'assistant_source_observation_account_id_assistant_source_account_id_fk' AND conrelid = 'assistant_source_observation'::regclass
  ) THEN
    ALTER TABLE "assistant_source_observation" ADD CONSTRAINT "assistant_source_observation_account_id_assistant_source_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."assistant_source_account"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assistant_source_account_token_unique" ON "assistant_source_account" USING btree ("organization_id","account_token");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_source_account_due_idx" ON "assistant_source_account" USING btree ("next_sync_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_source_account_user_idx" ON "assistant_source_account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_source_account_credential_idx" ON "assistant_source_account" USING btree ("credential_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assistant_source_item_identity_unique" ON "assistant_source_item" USING btree ("organization_id","provider","external_id","type","tenant");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_source_item_parent_idx" ON "assistant_source_item" USING btree ("organization_id","provider","tenant","parent_external_id","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_source_item_due_idx" ON "assistant_source_item" USING btree ("organization_id","provider","tenant","refresh_at") WHERE "assistant_source_item"."refresh_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_source_item_place_idx" ON "assistant_source_item" USING btree ("organization_id","provider","tenant") WHERE NOT "assistant_source_item"."is_document";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_source_observation_account_idx" ON "assistant_source_observation" USING btree ("account_id");