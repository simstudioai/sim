-- When an organization webhook endpoint last failed (SIM-1434), so a failure long after the
-- previous one starts a new failure streak. Additive and nullable: the deployed app never reads it.
ALTER TABLE "organization_webhook_endpoint" ADD COLUMN IF NOT EXISTS "last_failure_at" timestamp;
