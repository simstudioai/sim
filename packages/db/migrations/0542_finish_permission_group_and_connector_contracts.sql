-- Each statement autocommits under a short lock timeout so a busy table fails fast for migrate.ts to
-- retry rather than queue traffic behind its lock. Every statement is replay-safe.
COMMIT;--> statement-breakpoint
SET lock_timeout = '100ms';--> statement-breakpoint
-- migration-safe: contract of #11637 (SIM-1787, shipped in v0.9.88): permission groups are no longer a SCIM mapping target, and no release from v0.9.88 on declares, reads, or writes permission_group_id. Its foreign key and index go with it.
ALTER TABLE "scim_group_mapping" DROP COLUMN IF EXISTS "permission_group_id";--> statement-breakpoint
-- migration-safe: contract of #11637 (SIM-1787, shipped in v0.9.88): no release from v0.9.88 on declares, reads, or writes scim_group_mapping.source.
ALTER TABLE "scim_group_mapping" DROP COLUMN IF EXISTS "source";--> statement-breakpoint
-- migration-safe: contract of #11637 (SIM-1787, shipped in v0.9.88): groups have no members, and no release from v0.9.88 on declares, reads, or writes membership_mode.
ALTER TABLE "permission_group" DROP COLUMN IF EXISTS "membership_mode";--> statement-breakpoint
-- Script migration 0011 remapped every connector credential to a credential row, and every writer
-- checks the row exists. A reference to a credential deleted since then is already unusable: clear it
-- as deletion does, so the validation below cannot fail.
UPDATE "knowledge_connector" SET "credential_id" = NULL
WHERE "credential_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "credential" WHERE "credential"."id" = "knowledge_connector"."credential_id");--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'knowledge_connector_credential_id_credential_id_fk' AND conrelid = 'knowledge_connector'::regclass
  ) THEN
    ALTER TABLE "knowledge_connector" ADD CONSTRAINT "knowledge_connector_credential_id_credential_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."credential"("id") ON DELETE set null ON UPDATE no action NOT VALID;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "knowledge_connector" VALIDATE CONSTRAINT "knowledge_connector_credential_id_credential_id_fk";--> statement-breakpoint
SET lock_timeout = '5s';
