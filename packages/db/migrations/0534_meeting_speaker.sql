CREATE TABLE "meeting_speaker" (
	"meeting_id" text NOT NULL,
	"label" text NOT NULL,
	"inferred_name" text,
	"owner_name" text,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_speaker_pk" PRIMARY KEY("meeting_id","label"),
	CONSTRAINT "meeting_speaker_named_check" CHECK ("meeting_speaker"."inferred_name" IS NOT NULL OR "meeting_speaker"."owner_name" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "meeting_speaker" ADD CONSTRAINT "meeting_speaker_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;