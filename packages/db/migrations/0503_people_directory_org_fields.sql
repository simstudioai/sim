ALTER TABLE "people_directory_entry" ADD COLUMN IF NOT EXISTS "cost_center" text;--> statement-breakpoint
ALTER TABLE "people_directory_entry" ADD COLUMN IF NOT EXISTS "division" text;--> statement-breakpoint
ALTER TABLE "people_directory_entry" ADD COLUMN IF NOT EXISTS "employee_type" text;--> statement-breakpoint
ALTER TABLE "people_directory_stage" ADD COLUMN IF NOT EXISTS "cost_center" text;--> statement-breakpoint
ALTER TABLE "people_directory_stage" ADD COLUMN IF NOT EXISTS "division" text;--> statement-breakpoint
ALTER TABLE "people_directory_stage" ADD COLUMN IF NOT EXISTS "employee_type" text;