-- Lets a directory sync match a manager reference by employee number, record the reference an
-- ambiguous match names, and count references that match nobody. All three columns are additive:
-- the released app never names them, and a nullable column or one with a constant default rewrites
-- no rows. IF NOT EXISTS keeps a replay idempotent when an earlier migration's embedded COMMIT
-- leaves this one in autocommit.
ALTER TABLE "people_directory_issue" ADD COLUMN IF NOT EXISTS "reference" text;--> statement-breakpoint
ALTER TABLE "people_directory_stage" ADD COLUMN IF NOT EXISTS "employee_number" text;--> statement-breakpoint
ALTER TABLE "people_directory_sync" ADD COLUMN IF NOT EXISTS "unmatched_managers" integer DEFAULT 0 NOT NULL;
