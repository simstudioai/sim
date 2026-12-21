CREATE TABLE "meeting_doc_state" (
	"meeting_id" text NOT NULL,
	"part" text NOT NULL,
	"doc_state" "bytea" NOT NULL,
	"source_hash" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_doc_state_pk" PRIMARY KEY("meeting_id","part"),
	CONSTRAINT "meeting_doc_state_part_check" CHECK ("meeting_doc_state"."part" IN ('notes', 'summary'))
);
--> statement-breakpoint
ALTER TABLE "meeting_doc_state" ADD CONSTRAINT "meeting_doc_state_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;