ALTER TABLE "account" ADD COLUMN "refresh_revoked_notified_hash" text;--> statement-breakpoint
ALTER TABLE "credential" ADD COLUMN "reauth_notified_at" timestamp;