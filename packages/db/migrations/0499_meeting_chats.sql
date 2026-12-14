ALTER TYPE "public"."chat_type" ADD VALUE IF NOT EXISTS 'meeting';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_passage" (
	"meeting_id" text NOT NULL,
	"passage" integer NOT NULL,
	"search" "tsvector" NOT NULL,
	CONSTRAINT "meeting_passage_pk" PRIMARY KEY("meeting_id","passage")
);
--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN IF NOT EXISTS "transcript_full_at_ms" integer;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "meeting_passage" ADD CONSTRAINT "meeting_passage_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
-- migration-safe: nothing reads the column, and Meetings has never been on. Its index goes with it.
ALTER TABLE "meeting_segment" DROP COLUMN IF EXISTS "search";
