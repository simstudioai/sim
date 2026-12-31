-- Meeting notes: a meeting, its transcript, notes, summary, attendees, shares and chats.
-- Every table is new and empty, so its indexes are built on no rows; its foreign keys take a brief
-- SHARE ROW EXCLUSIVE on "user", "organization" and "copilot_chats". The COMMIT lets go of what
-- earlier files in the batch have locked, and has each statement here hold only its own lock: none
-- waits while holding another. Every statement is idempotent so a replay re-runs cleanly.
COMMIT;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."meeting_ended_by" AS ENUM('owner', 'watchdog', 'takeover', 'access_lost');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."meeting_segment_kind" AS ENUM('speech', 'gap');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."meeting_status" AS ENUM('recording', 'paused', 'processing', 'ready', 'failed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."meeting_track" AS ENUM('me', 'others');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"title" text NOT NULL,
	"title_search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', "meeting"."title")) STORED,
	"calendar_event" jsonb,
	"series_key" text GENERATED ALWAYS AS (coalesce("meeting"."calendar_event" ->> 'recurringEventId', "meeting"."calendar_event" ->> 'iCalUid')) STORED,
	"status" "meeting_status" NOT NULL,
	"status_reason" text,
	"capture" integer DEFAULT 1 NOT NULL,
	"started_at" timestamp NOT NULL,
	"time_zone" text NOT NULL,
	"ended_at" timestamp,
	"ended_by" "meeting_ended_by",
	"last_heartbeat_at" timestamp NOT NULL,
	"recorder_device_id" text NOT NULL,
	"stt_model" text NOT NULL,
	"transcript_deleted_at" timestamp,
	"deleted_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_ended_after_start_check" CHECK ("meeting"."ended_at" IS NULL OR "meeting"."ended_at" >= "meeting"."started_at")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_attendee" (
	"meeting_id" text NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"is_organizer" boolean DEFAULT false NOT NULL,
	CONSTRAINT "meeting_attendee_pk" PRIMARY KEY("meeting_id","email"),
	CONSTRAINT "meeting_attendee_email_check" CHECK ("meeting_attendee"."email" = lower("meeting_attendee"."email"))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_chat" (
	"meeting_id" text NOT NULL,
	"user_id" text NOT NULL,
	"chat_id" uuid NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_chat_pk" PRIMARY KEY("meeting_id","user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_note" (
	"meeting_id" text PRIMARY KEY NOT NULL,
	"content" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', "meeting_note"."content")) STORED
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_segment" (
	"meeting_id" text NOT NULL,
	"seq" integer NOT NULL,
	"capture" integer NOT NULL,
	"kind" "meeting_segment_kind" NOT NULL,
	"track" "meeting_track" NOT NULL,
	"speaker_label" text,
	"text" text NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', "meeting_segment"."text")) STORED,
	CONSTRAINT "meeting_segment_pk" PRIMARY KEY("meeting_id","seq"),
	CONSTRAINT "meeting_segment_span_check" CHECK ("meeting_segment"."end_ms" >= "meeting_segment"."start_ms")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_share" (
	"meeting_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_share_pk" PRIMARY KEY("meeting_id","user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_summary" (
	"meeting_id" text PRIMARY KEY NOT NULL,
	"gist" text NOT NULL,
	"body" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"edited_by_owner_at" timestamp,
	"model" text NOT NULL,
	"generated_at" timestamp NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', "meeting_summary"."gist" || ' ' || "meeting_summary"."body")) STORED
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting" ADD CONSTRAINT "meeting_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting" ADD CONSTRAINT "meeting_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting_attendee" ADD CONSTRAINT "meeting_attendee_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting_chat" ADD CONSTRAINT "meeting_chat_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting_chat" ADD CONSTRAINT "meeting_chat_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting_chat" ADD CONSTRAINT "meeting_chat_chat_id_copilot_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."copilot_chats"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting_note" ADD CONSTRAINT "meeting_note_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting_segment" ADD CONSTRAINT "meeting_segment_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting_share" ADD CONSTRAINT "meeting_share_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting_share" ADD CONSTRAINT "meeting_share_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting_summary" ADD CONSTRAINT "meeting_summary_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meeting_one_active_recording_idx" ON "meeting" USING btree ("owner_user_id") WHERE "meeting"."status" IN ('recording', 'paused') AND "meeting"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_owner_started_idx" ON "meeting" USING btree ("owner_user_id","started_at","id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_org_started_idx" ON "meeting" USING btree ("organization_id","started_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_series_idx" ON "meeting" USING btree ("owner_user_id","series_key","started_at") WHERE "meeting"."series_key" IS NOT NULL AND "meeting"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_title_search_idx" ON "meeting" USING gin ("title_search");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_attendee_email_idx" ON "meeting_attendee" USING btree ("email");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meeting_chat_chat_idx" ON "meeting_chat" USING btree ("chat_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_chat_user_idx" ON "meeting_chat" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_note_search_idx" ON "meeting_note" USING gin ("search");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_segment_search_idx" ON "meeting_segment" USING gin ("meeting_id","search") WITH (fastupdate=off);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_share_user_idx" ON "meeting_share" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_summary_search_idx" ON "meeting_summary" USING gin ("search");
--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "meeting_settings" jsonb;
