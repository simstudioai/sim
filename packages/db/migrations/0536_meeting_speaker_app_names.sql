-- Every statement is replay-safe: one before the COMMIT may already have run when this is retried.
CREATE TABLE IF NOT EXISTS "meeting_speaker_turn" (
	"meeting_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	CONSTRAINT "meeting_speaker_turn_pk" PRIMARY KEY("meeting_id","start_ms","kind","name"),
	CONSTRAINT "meeting_speaker_turn_kind_check" CHECK ("meeting_speaker_turn"."kind" IN ('speaking', 'roster')),
	CONSTRAINT "meeting_speaker_turn_span_check" CHECK ("meeting_speaker_turn"."end_ms" > "meeting_speaker_turn"."start_ms")
);
--> statement-breakpoint
ALTER TABLE "meeting_speaker" ADD COLUMN IF NOT EXISTS "app_name" text;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'meeting_speaker_turn_meeting_id_meeting_id_fk'
      AND conrelid = 'meeting_speaker_turn'::regclass
  ) THEN
    ALTER TABLE "meeting_speaker_turn" ADD CONSTRAINT "meeting_speaker_turn_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
-- The wider CHECK goes on before the narrower one comes off, so a voice is never without one.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'meeting_speaker_any_name_check'
      AND conrelid = 'meeting_speaker'::regclass
  ) THEN
    ALTER TABLE "meeting_speaker" ADD CONSTRAINT "meeting_speaker_any_name_check" CHECK ("meeting_speaker"."inferred_name" IS NOT NULL OR "meeting_speaker"."owner_name" IS NOT NULL OR "meeting_speaker"."app_name" IS NOT NULL) NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
-- migration-safe: replaced in this migration by meeting_speaker_any_name_check, added just above, which accepts every row the narrower check does; the deployed app never writes app_name, so every row it writes, before or after this, satisfies both.
ALTER TABLE "meeting_speaker" DROP CONSTRAINT IF EXISTS "meeting_speaker_named_check";--> statement-breakpoint
-- Validate outside the transaction that added the CHECK, so it never holds the table's lock.
COMMIT;
--> statement-breakpoint
ALTER TABLE "meeting_speaker" VALIDATE CONSTRAINT "meeting_speaker_any_name_check";
