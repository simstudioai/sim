-- Raise the OAuth refresh-token rotation cap from 1,000 to 10,000 (SIM-2014). Loosening only: the
-- deployed app caps at 1,000, which the new constraints still allow. Each new CHECK is added NOT
-- VALID, validated without blocking writes, and only then is the old one dropped. Every statement
-- is replay-safe and commits on its own, so no two of these locks are held together.
COMMIT;--> statement-breakpoint
-- A busy table fails fast for migrate.ts to retry rather than queue traffic behind an ACCESS
-- EXCLUSIVE lock.
SET lock_timeout = '100ms';--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'oauth_refresh_token_generation_max_check' AND conrelid = 'oauth_refresh_token'::regclass
  ) THEN
    ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_generation_max_check" CHECK ("oauth_refresh_token"."generation" BETWEEN 0 AND 10000) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'oauth_token_family_generation_max_check' AND conrelid = 'oauth_token_family'::regclass
  ) THEN
    ALTER TABLE "oauth_token_family" ADD CONSTRAINT "oauth_token_family_generation_max_check" CHECK ("oauth_token_family"."current_generation" BETWEEN 0 AND 10000) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" VALIDATE CONSTRAINT "oauth_refresh_token_generation_max_check";--> statement-breakpoint
ALTER TABLE "oauth_token_family" VALIDATE CONSTRAINT "oauth_token_family_generation_max_check";--> statement-breakpoint
-- migration-safe: replaced by the validated, looser oauth_refresh_token_generation_max_check above; no code names the old constraint.
ALTER TABLE "oauth_refresh_token" DROP CONSTRAINT IF EXISTS "oauth_refresh_token_generation_check";--> statement-breakpoint
-- migration-safe: replaced by the validated, looser oauth_token_family_generation_max_check above; no code names the old constraint.
ALTER TABLE "oauth_token_family" DROP CONSTRAINT IF EXISTS "oauth_token_family_generation_check";--> statement-breakpoint
SET lock_timeout = '5s';
