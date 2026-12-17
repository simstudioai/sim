-- People directory change history (SIM-1423): a new table each publish writes who joined, who left
-- and what changed into, and a nullable column on directory entries and their stage for the ID the
-- source keeps for a person across its records (a SCIM provider's externalId), which history keys
-- the person on.
--
-- Rollout: additive only. The deployed app never names the new table or columns; its stage and
-- entry writes leave the columns null, which the new app reads as "no source key". The new
-- indexes are on the new, empty table. Every statement is replay-safe.
CREATE TABLE IF NOT EXISTS "people_directory_change" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"person_key" text NOT NULL,
	"kind" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"managers" text[] NOT NULL,
	"departed_managers" text[],
	"published_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "people_directory_entry" ADD COLUMN IF NOT EXISTS "source_key" text;--> statement-breakpoint
ALTER TABLE "people_directory_stage" ADD COLUMN IF NOT EXISTS "source_key" text;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'people_directory_change_organization_id_people_directory_sync_organization_id_fk' AND conrelid = 'people_directory_change'::regclass) THEN
    ALTER TABLE "people_directory_change" ADD CONSTRAINT "people_directory_change_organization_id_people_directory_sync_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."people_directory_sync"("organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "people_directory_change_published_idx" ON "people_directory_change" USING btree ("organization_id","published_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "people_directory_change_expiry_idx" ON "people_directory_change" USING btree ("published_at");
