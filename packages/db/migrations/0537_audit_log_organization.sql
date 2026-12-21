-- Replay-safe: an earlier migration in the same run commits, so this can be retried after it has run.
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "organization_id" text;
