CREATE TABLE "content_use_tracking" (
	"id" text PRIMARY KEY NOT NULL,
	"tracking_started_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_last_used" (
	"document_id" text PRIMARY KEY NOT NULL,
	"knowledge_base_id" text NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL
) WITH (fillfactor = 70);
--> statement-breakpoint
CREATE TABLE "workspace_file_last_used" (
	"file_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL
) WITH (fillfactor = 70);
--> statement-breakpoint
ALTER TABLE "document_last_used" ADD CONSTRAINT "document_last_used_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_file_last_used" ADD CONSTRAINT "workspace_file_last_used_file_id_workspace_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."workspace_files"("id") ON DELETE cascade ON UPDATE no action;