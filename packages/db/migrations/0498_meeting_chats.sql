ALTER TYPE "public"."chat_type" ADD VALUE IF NOT EXISTS 'meeting';--> statement-breakpoint
CREATE TABLE "meeting_passage" (
	"meeting_id" text NOT NULL,
	"passage" integer NOT NULL,
	"search" "tsvector" NOT NULL,
	CONSTRAINT "meeting_passage_pk" PRIMARY KEY("meeting_id","passage")
);
--> statement-breakpoint
ALTER TABLE "meeting_passage" ADD CONSTRAINT "meeting_passage_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;