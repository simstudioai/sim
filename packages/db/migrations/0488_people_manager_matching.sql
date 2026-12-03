ALTER TABLE "people_directory_issue" ADD COLUMN "reference" text;--> statement-breakpoint
ALTER TABLE "people_directory_stage" ADD COLUMN "employee_number" text;--> statement-breakpoint
ALTER TABLE "people_directory_sync" ADD COLUMN "unmatched_managers" integer DEFAULT 0 NOT NULL;