-- Every statement is idempotent so a replay re-runs cleanly: an upgrade that also applies 0494 runs
-- these in autocommit, after its embedded COMMIT.
ALTER TABLE "account" ADD COLUMN IF NOT EXISTS "refresh_revoked_notified_hash" text;--> statement-breakpoint
ALTER TABLE "credential" ADD COLUMN IF NOT EXISTS "reauth_notified_at" timestamp;
