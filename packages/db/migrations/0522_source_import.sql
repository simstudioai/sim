-- Imports from other products (SIM-1336): the per-source settings, the imports of people and of whole
-- organizations with their runs and ledger, and what a meeting needs to be imported instead of recorded.
--
-- Every statement is replay-safe, and the file commits first so each one keeps its locks only until
-- it ends.
-- migration-safe: additive for the deployed app. New tables; two nullable columns on "meeting";
-- two CHECKs added NOT VALID and validated after their own commit; NOT NULL dropped from four
-- columns the deployed app always writes; one partial unique index built concurrently.
COMMIT;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "source_import" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"scope" text DEFAULT 'person' NOT NULL,
	"user_id" text,
	"source" text NOT NULL,
	"connected_at" timestamp,
	"external_account_id" text,
	"external_host" text,
	"capabilities" jsonb,
	"reconnect_notified_at" timestamp,
	"keep_importing" boolean DEFAULT true NOT NULL,
	"next_run_at" timestamp,
	"discovery_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"destinations" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"first_imported_at" timestamp,
	"last_run_completed_at" timestamp,
	"report_seen_at" timestamp,
	"imported_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"last_reminded_at" timestamp,
	"owner_left_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "source_import_scope_check" CHECK ("source_import"."scope" IN ('person', 'organization')),
	CONSTRAINT "source_import_owner_check" CHECK (("source_import"."scope" = 'person') = ("source_import"."user_id" IS NOT NULL)),
	CONSTRAINT "source_import_organization_check" CHECK ("source_import"."scope" <> 'organization' OR (NOT "source_import"."keep_importing" AND "source_import"."next_run_at" IS NULL AND "source_import"."owner_left_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "source_import_choice" (
	"import_id" text NOT NULL,
	"section" text NOT NULL,
	"mode" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "source_import_choice_pk" PRIMARY KEY("import_id","section"),
	CONSTRAINT "source_import_choice_mode_check" CHECK ("source_import_choice"."mode" IN ('all_except_excluded', 'only_selected'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "source_import_item" (
	"id" text PRIMARY KEY NOT NULL,
	"import_id" text NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"summary_external_id" text,
	"notes_external_id" text,
	"section" text NOT NULL,
	"owned_by_caller" boolean NOT NULL,
	"owner_email" text,
	"title" text NOT NULL,
	"source_url" text,
	"selected" boolean NOT NULL,
	"status" text DEFAULT 'found' NOT NULL,
	"gone_at" timestamp,
	"reason" text,
	"detail" text,
	"preview_notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_created_at" timestamp,
	"source_updated_at" timestamp,
	"sort_at" timestamp NOT NULL,
	"version_key" text NOT NULL,
	"handled_version_key" text,
	"pending" boolean GENERATED ALWAYS AS ("source_import_item"."selected" AND "source_import_item"."status" <> 'deleted_in_sim' AND "source_import_item"."gone_at" IS NULL AND "source_import_item"."handled_version_key" IS DISTINCT FROM "source_import_item"."version_key") STORED,
	"sim_object_type" text,
	"sim_object_id" text,
	"sim_revision" text,
	"content_hash" text,
	"conflict_object_id" text,
	"conflict_revision" text,
	"conflict_content_hash" text,
	"extra_objects" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_seen_run_id" text,
	"settled_run_id" text,
	"imported_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "source_import_item_status_check" CHECK ("source_import_item"."status" IN ('found', 'imported', 'skipped', 'waiting', 'failed', 'deleted_in_sim')),
	CONSTRAINT "source_import_item_parts_check" CHECK (CASE WHEN "source_import_item"."kind" = 'meeting' THEN ("source_import_item"."external_id" IS NOT DISTINCT FROM "source_import_item"."summary_external_id" OR "source_import_item"."external_id" IS NOT DISTINCT FROM "source_import_item"."notes_external_id") AND "source_import_item"."summary_external_id" IS DISTINCT FROM "source_import_item"."notes_external_id" ELSE "source_import_item"."summary_external_id" IS NULL AND "source_import_item"."notes_external_id" IS NULL END),
	CONSTRAINT "source_import_item_object_check" CHECK (("source_import_item"."sim_object_id" IS NULL) = ("source_import_item"."sim_object_type" IS NULL) AND ("source_import_item"."sim_object_id" IS NULL) = ("source_import_item"."sim_revision" IS NULL) AND ("source_import_item"."status" <> 'imported' OR "source_import_item"."sim_object_id" IS NOT NULL) AND ("source_import_item"."sim_object_id" IS NOT NULL OR "source_import_item"."content_hash" IS NULL)),
	CONSTRAINT "source_import_item_conflict_check" CHECK (("source_import_item"."conflict_object_id" IS NULL) = ("source_import_item"."conflict_revision" IS NULL) AND ("source_import_item"."conflict_object_id" IS NOT NULL OR "source_import_item"."conflict_content_hash" IS NULL))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "source_import_run" (
	"id" text PRIMARY KEY NOT NULL,
	"import_id" text NOT NULL,
	"trigger" text NOT NULL,
	"started_by" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"lease" integer DEFAULT 0 NOT NULL,
	"progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"heartbeat_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"started_at" timestamp,
	"completed_at" timestamp,
	CONSTRAINT "source_import_run_status_check" CHECK ("source_import_run"."status" IN ('queued', 'running', 'paused', 'completed', 'failed', 'canceled'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "source_import_settings" (
	"organization_id" text NOT NULL,
	"source" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"sync_interval_minutes" integer DEFAULT 1440 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "source_import_settings_pk" PRIMARY KEY("organization_id","source"),
	CONSTRAINT "source_import_settings_interval_check" CHECK ("source_import_settings"."sync_interval_minutes" > 0)
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "source_import" ADD CONSTRAINT "source_import_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "source_import" ADD CONSTRAINT "source_import_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "source_import_choice" ADD CONSTRAINT "source_import_choice_import_id_source_import_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."source_import"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "source_import_item" ADD CONSTRAINT "source_import_item_import_id_source_import_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."source_import"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "source_import_run" ADD CONSTRAINT "source_import_run_import_id_source_import_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."source_import"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "source_import_run" ADD CONSTRAINT "source_import_run_started_by_user_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "source_import_settings" ADD CONSTRAINT "source_import_settings_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "source_import_settings" ADD CONSTRAINT "source_import_settings_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "source_import_person_unique" ON "source_import" USING btree ("organization_id","user_id","source");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "source_import_organization_unique" ON "source_import" USING btree ("organization_id","source") WHERE "source_import"."scope" = 'organization';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_import_user_idx" ON "source_import" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_import_due_idx" ON "source_import" USING btree ("next_run_at") WHERE "source_import"."keep_importing" AND "source_import"."next_run_at" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_import_owner_left_idx" ON "source_import" USING btree ("owner_left_at") WHERE "source_import"."owner_left_at" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "source_import_item_identity_unique" ON "source_import_item" USING btree ("import_id","kind","external_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "source_import_item_summary_unique" ON "source_import_item" USING btree ("import_id","summary_external_id") WHERE "source_import_item"."summary_external_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "source_import_item_notes_unique" ON "source_import_item" USING btree ("import_id","notes_external_id") WHERE "source_import_item"."notes_external_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_import_item_list_idx" ON "source_import_item" USING btree ("import_id","section","sort_at","id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_import_item_pending_idx" ON "source_import_item" USING btree ("import_id","kind","id") WHERE "source_import_item"."pending";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_import_item_status_idx" ON "source_import_item" USING btree ("import_id","status","section");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_import_item_object_idx" ON "source_import_item" USING btree ("sim_object_id") WHERE "source_import_item"."sim_object_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "source_import_run_one_unfinished_idx" ON "source_import_run" USING btree ("import_id") WHERE "source_import_run"."status" IN ('queued', 'running', 'paused');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_import_run_import_created_idx" ON "source_import_run" USING btree ("import_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "source_import_run_started_by_idx" ON "source_import_run" USING btree ("started_by") WHERE "source_import_run"."started_by" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "import_source" text;
--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "import_external_id" text;
--> statement-breakpoint
-- The checks go on before the columns loosen, so no row is ever written without them. NOT VALID
-- checks every new write at once and leaves the rows already there to the validation below.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'meeting_import_identity_check' AND conrelid = 'meeting'::regclass
  ) THEN
    ALTER TABLE "meeting" ADD CONSTRAINT "meeting_import_identity_check" CHECK (("meeting"."import_source" IS NULL) = ("meeting"."import_external_id" IS NULL)) NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'meeting_origin_check' AND conrelid = 'meeting'::regclass
  ) THEN
    ALTER TABLE "meeting" ADD CONSTRAINT "meeting_origin_check" CHECK (("meeting"."import_source" IS NULL AND "meeting"."recorder_device_id" IS NOT NULL AND "meeting"."stt_model" IS NOT NULL AND "meeting"."last_heartbeat_at" IS NOT NULL) OR ("meeting"."import_source" IS NOT NULL AND "meeting"."recorder_device_id" IS NULL AND "meeting"."stt_model" IS NULL AND "meeting"."last_heartbeat_at" IS NULL AND "meeting"."status" = 'ready' AND "meeting"."ended_by" IS NULL AND "meeting"."summary_request_id" IS NULL AND "meeting"."recorded_ms" = 0 AND "meeting"."billed_ms" = 0)) NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
-- A recorded meeting still needs all three: "meeting_origin_check" now says so.
ALTER TABLE "meeting" ALTER COLUMN "recorder_device_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "meeting" ALTER COLUMN "stt_model" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "meeting" ALTER COLUMN "last_heartbeat_at" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "meeting_summary" ALTER COLUMN "model" DROP NOT NULL;
--> statement-breakpoint
-- Each scan runs in its own transaction, under a lock that lets meetings be read and written.
ALTER TABLE "meeting" VALIDATE CONSTRAINT "meeting_import_identity_check";
--> statement-breakpoint
ALTER TABLE "meeting" VALIDATE CONSTRAINT "meeting_origin_check";
--> statement-breakpoint
-- A failed concurrent build leaves an INVALID index that IF NOT EXISTS would skip: move it aside
-- so the build below replaces it.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('meeting_import_identity_unique_failed_0522')
      AND (indisvalid OR indrelid <> 'meeting'::regclass)
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index meeting_import_identity_unique_failed_0522';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('meeting_import_identity_unique')
      AND indrelid = 'meeting'::regclass AND NOT indisvalid
  ) THEN
    ALTER INDEX "meeting_import_identity_unique" RENAME TO "meeting_import_identity_unique_failed_0522";
  END IF;
END $$;
--> statement-breakpoint
SET lock_timeout = 0;
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "meeting_import_identity_unique_failed_0522";
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "meeting_import_identity_unique" ON "meeting" USING btree ("organization_id","owner_user_id","import_source","import_external_id") WHERE "meeting"."import_source" IS NOT NULL;
--> statement-breakpoint
SET lock_timeout = '5s';
