-- Personal API key scopes (SIM-1311), and the `api` surface in the two daily activity tables. Every
-- statement is replay-safe.
-- migration-safe: one nullable column without a default, so adding it rewrites nothing; the deployed app neither reads nor writes it.
ALTER TABLE "api_key" ADD COLUMN IF NOT EXISTS "scopes" text[];--> statement-breakpoint
-- Every API request reads this table, so its lock is released before waiting on the two below.
COMMIT;
--> statement-breakpoint
-- migration-safe: only widens the check by one value, so every row the deployed app holds or writes still passes; NOT VALID skips the scan under this lock.
ALTER TABLE "organization_member_activity_daily" DROP CONSTRAINT IF EXISTS "organization_member_activity_daily_surface_check", ADD CONSTRAINT "organization_member_activity_daily_surface_check" CHECK ("organization_member_activity_daily"."surface" IN ('assistant', 'agent', 'search', 'search_mcp', 'slack', 'workflows', 'api')) NOT VALID;--> statement-breakpoint
-- migration-safe: only widens the check by one value, so every row the deployed app holds or writes still passes; NOT VALID skips the scan under this lock.
ALTER TABLE "organization_search_integration_daily" DROP CONSTRAINT IF EXISTS "organization_search_integration_daily_surface_check", ADD CONSTRAINT "organization_search_integration_daily_surface_check" CHECK ("organization_search_integration_daily"."surface" IN ('assistant', 'agent', 'search', 'search_mcp', 'slack', 'workflows', 'api')) NOT VALID;--> statement-breakpoint
-- Each statement commits on its own from here, so the validating scans hold no lock from the swaps.
ALTER TABLE "organization_member_activity_daily" VALIDATE CONSTRAINT "organization_member_activity_daily_surface_check";--> statement-breakpoint
ALTER TABLE "organization_search_integration_daily" VALIDATE CONSTRAINT "organization_search_integration_daily_surface_check";
