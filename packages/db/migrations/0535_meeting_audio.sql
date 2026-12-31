CREATE TYPE "public"."meeting_audio_status" AS ENUM('awaiting_upload', 'uploaded', 'transcribed', 'failed', 'abandoned');--> statement-breakpoint
CREATE TABLE "meeting_audio" (
	"meeting_id" text NOT NULL,
	"capture" integer NOT NULL,
	"track" "meeting_track" NOT NULL,
	"organization_id" text NOT NULL,
	"storage_key" text NOT NULL,
	"status" "meeting_audio_status" DEFAULT 'awaiting_upload' NOT NULL,
	"summary_request_id" text NOT NULL,
	"duration_ms" integer,
	"byte_size" integer,
	"timeline" jsonb,
	"failure_reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"uploaded_at" timestamp,
	"object_deleted_at" timestamp,
	"delete_failed_at" timestamp,
	CONSTRAINT "meeting_audio_pk" PRIMARY KEY("meeting_id","capture","track")
);
--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN "transcript_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "meeting_audio_stored_idx" ON "meeting_audio" USING btree ("created_at") WHERE "meeting_audio"."object_deleted_at" IS NULL;