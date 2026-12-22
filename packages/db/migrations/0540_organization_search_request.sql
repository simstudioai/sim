-- 0539 ends drizzle's transaction with COMMIT, so this file runs one statement at a time and a
-- failed run replays it from the top: every statement must be safe to run twice.
CREATE TABLE IF NOT EXISTS "organization_search_request" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text,
	"request_type" text NOT NULL,
	"surface" text NOT NULL,
	"auth_kind" text,
	"client_name" text,
	"outcome" text NOT NULL,
	"duration_ms" integer,
	"chat_id" text,
	"execution_id" text,
	"billing_request_id" text,
	"cost" numeric,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "organization_search_request_outcome_check" CHECK ("organization_search_request"."outcome" IN ('pending', 'success', 'error', 'cancelled', 'rate_limited', 'refused'))
);
--> statement-breakpoint
-- The foreign key briefly locks "user" against writes: fail fast for migrate.ts to retry.
SET lock_timeout = '100ms';--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'organization_search_request_user_id_user_id_fk' AND conrelid = 'organization_search_request'::regclass
  ) THEN
    ALTER TABLE "organization_search_request" ADD CONSTRAINT "organization_search_request_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_search_request_org_created_idx" ON "organization_search_request" USING btree ("organization_id","created_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_search_request_user_idx" ON "organization_search_request" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "organization_search_request_billing_request_unique" ON "organization_search_request" USING btree ("billing_request_id") WHERE "organization_search_request"."billing_request_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_search_request_pending_idx" ON "organization_search_request" USING btree ("created_at") WHERE "organization_search_request"."outcome" = 'pending';