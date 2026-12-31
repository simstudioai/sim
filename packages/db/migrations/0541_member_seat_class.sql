-- Every statement is replay-safe and commits on its own, so the locks on these busy tables are
-- never held together.
COMMIT;--> statement-breakpoint
-- A busy table fails fast for migrate.ts to retry rather than queue traffic behind an ACCESS
-- EXCLUSIVE lock.
SET lock_timeout = '100ms';--> statement-breakpoint
ALTER TABLE "invitation" ADD COLUMN IF NOT EXISTS "seat_class" text DEFAULT 'platform' NOT NULL;--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN IF NOT EXISTS "seat_class" text DEFAULT 'platform' NOT NULL;--> statement-breakpoint
ALTER TABLE "sso_provider" ADD COLUMN IF NOT EXISTS "jit_seat_class" text DEFAULT 'platform' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'invitation_seat_class_check' AND conrelid = 'invitation'::regclass
  ) THEN
    ALTER TABLE "invitation" ADD CONSTRAINT "invitation_seat_class_check" CHECK ("invitation"."seat_class" IN ('platform', 'search')) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'member_seat_class_check' AND conrelid = 'member'::regclass
  ) THEN
    ALTER TABLE "member" ADD CONSTRAINT "member_seat_class_check" CHECK ("member"."seat_class" IN ('platform', 'search')) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sso_provider_jit_seat_class_check' AND conrelid = 'sso_provider'::regclass
  ) THEN
    ALTER TABLE "sso_provider" ADD CONSTRAINT "sso_provider_jit_seat_class_check" CHECK ("sso_provider"."jit_seat_class" IN ('platform', 'search')) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "invitation" VALIDATE CONSTRAINT "invitation_seat_class_check";--> statement-breakpoint
ALTER TABLE "member" VALIDATE CONSTRAINT "member_seat_class_check";--> statement-breakpoint
ALTER TABLE "sso_provider" VALIDATE CONSTRAINT "sso_provider_jit_seat_class_check";--> statement-breakpoint
SET lock_timeout = '5s';