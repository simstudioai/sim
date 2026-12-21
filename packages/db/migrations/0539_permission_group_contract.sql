-- Permission groups govern workspaces only (SIM-1787): one group per workspace becomes a constraint,
-- and what remained of group members and of directory groups mapped to permission groups goes.
--
-- The unique index comes before the drop: a database where two groups of an organization still list
-- one workspace stops there with its member lists intact. Nothing else checks that the groups were
-- migrated; the v0.9.87 script does that.
--
-- Every statement is replay-safe and commits on its own. permission_group.membership_mode and
-- scim_group_mapping.permission_group_id and source are only un-declared here: v0.9.87 names them
-- when it inserts, so their DROP COLUMN waits for the next release (contract-pending in schema.ts).
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
-- A workspace detached from an organization keeps its listing there, so v0.9.87 could add a second one
-- in the organization it joined next. A listing outside the workspace's current organization governs
-- nothing: it goes once the workspace is in another organization or has another listing.
DELETE FROM "permission_group_workspace" AS "stale"
USING "workspace"
WHERE "workspace"."id" = "stale"."workspace_id"
  AND "workspace"."organization_id" IS DISTINCT FROM "stale"."organization_id"
  AND (
    "workspace"."organization_id" IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM "permission_group_workspace" AS "other"
      WHERE "other"."workspace_id" = "stale"."workspace_id" AND "other"."id" <> "stale"."id"
    )
  );--> statement-breakpoint
-- A failed concurrent build leaves an invalid index that IF NOT EXISTS would keep: move it aside so the
-- build below replaces it. A valid one stays, so a retry never leaves the rule unenforced.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('permission_group_workspace_workspace_unique')
      AND indrelid = 'permission_group_workspace'::regclass AND NOT indisvalid
  ) THEN
    ALTER INDEX "permission_group_workspace_workspace_unique" RENAME TO "permission_group_workspace_workspace_unique_failed";
  END IF;
END $$;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "permission_group_workspace_workspace_unique_failed";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "permission_group_workspace_workspace_unique" ON "permission_group_workspace" USING btree ("workspace_id");--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "permission_group_workspace_workspace_id_idx";--> statement-breakpoint
-- No release from v0.9.87 on reads or writes these rows, and the new check refuses them.
DELETE FROM "scim_group_mapping" WHERE "target_kind" = 'permission_group';--> statement-breakpoint
DELETE FROM "scim_projection_grant" WHERE "target_kind" = 'permission_group';--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('scim_group_mapping_target_unique')
      AND indrelid = 'scim_group_mapping'::regclass AND NOT indisvalid
  ) THEN
    ALTER INDEX "scim_group_mapping_target_unique" RENAME TO "scim_group_mapping_target_unique_failed";
  END IF;
END $$;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "scim_group_mapping_target_unique_failed";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "scim_group_mapping_target_unique" ON "scim_group_mapping" USING btree ("group_id","target_kind",coalesce("workspace_id", "role"));--> statement-breakpoint
-- Short timeouts from here: a busy table fails fast for migrate.ts to retry rather than queue traffic
-- behind an ACCESS EXCLUSIVE lock.
SET lock_timeout = '100ms';--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'scim_group_mapping_target_check' AND conrelid = 'scim_group_mapping'::regclass
  ) THEN
    ALTER TABLE "scim_group_mapping" ADD CONSTRAINT "scim_group_mapping_target_check" CHECK ((
        ("scim_group_mapping"."target_kind" = 'workspace' AND "scim_group_mapping"."workspace_id" IS NOT NULL AND "scim_group_mapping"."permission_type" IS NOT NULL AND "scim_group_mapping"."role" IS NULL)
        OR ("scim_group_mapping"."target_kind" = 'org_role' AND "scim_group_mapping"."role" IS NOT NULL AND "scim_group_mapping"."workspace_id" IS NULL AND "scim_group_mapping"."permission_type" IS NULL)
      )) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "scim_group_mapping" VALIDATE CONSTRAINT "scim_group_mapping_target_check";--> statement-breakpoint
-- migration-safe: replaced by the stricter scim_group_mapping_target_check above; v0.9.87 (#11554) writes only workspace and org_role mappings, which both accept.
ALTER TABLE "scim_group_mapping" DROP CONSTRAINT IF EXISTS "scim_group_mapping_target_shape";--> statement-breakpoint
-- migration-safe: contract of #11554 (shipped in v0.9.87): groups have no members, and no app code from v0.9.87 on reads or writes permission_group_member.
DROP TABLE IF EXISTS "permission_group_member";--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "scim_group_mapping_group_target_unique";--> statement-breakpoint
SET lock_timeout = '5s';
