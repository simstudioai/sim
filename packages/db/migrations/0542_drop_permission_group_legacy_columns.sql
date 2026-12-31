-- Each drop autocommits under a short lock timeout so a busy table fails fast for migrate.ts to retry
-- rather than queue traffic behind its ACCESS EXCLUSIVE lock. Every statement is replay-safe.
COMMIT;--> statement-breakpoint
SET lock_timeout = '100ms';--> statement-breakpoint
-- migration-safe: contract of #11637 (SIM-1787, shipped in v0.9.88): permission groups are no longer a SCIM mapping target, and no release from v0.9.88 on declares, reads, or writes permission_group_id. Its foreign key and index go with it.
ALTER TABLE "scim_group_mapping" DROP COLUMN IF EXISTS "permission_group_id";--> statement-breakpoint
-- migration-safe: contract of #11637 (SIM-1787, shipped in v0.9.88): no release from v0.9.88 on declares, reads, or writes scim_group_mapping.source.
ALTER TABLE "scim_group_mapping" DROP COLUMN IF EXISTS "source";--> statement-breakpoint
-- migration-safe: contract of #11637 (SIM-1787, shipped in v0.9.88): groups have no members, and no release from v0.9.88 on declares, reads, or writes membership_mode.
ALTER TABLE "permission_group" DROP COLUMN IF EXISTS "membership_mode";--> statement-breakpoint
SET lock_timeout = '5s';
