CREATE TABLE "content_use_tracking" (
	"id" text PRIMARY KEY NOT NULL,
	"tracking_started_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "last_used_at" timestamp;--> statement-breakpoint
ALTER TABLE "workspace_files" ADD COLUMN "last_used_at" timestamp;