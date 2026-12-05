-- Two-factor authentication. Additive only: the released app never names these columns or the
-- table, and a boolean column with a constant default rewrites no rows. IF NOT EXISTS keeps a
-- replay idempotent when an earlier migration's embedded COMMIT leaves this one in autocommit.
-- `user` is altered first, so the foreign key below upgrades no lock it already holds and
-- `organization` is never held while `user` waits.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "two_factor_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "two_factor" (
	"id" text PRIMARY KEY NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" text NOT NULL CONSTRAINT "two_factor_user_id_user_id_fk" REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action,
	"verified" boolean DEFAULT true NOT NULL,
	"failed_verification_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "two_factor_user_id_idx" ON "two_factor" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "require_two_factor" boolean DEFAULT false NOT NULL;
