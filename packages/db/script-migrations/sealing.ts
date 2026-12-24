import { ScriptMigrationDeferred } from '@sim/db/script-migrations/types'
import type { Sql } from 'postgres'

/**
 * Recorded by the migrate step of the first release whose processes read sealed id tokens, inbox
 * secrets and workflow secrets (SIM-1390, SIM-1392).
 */
export const SEALED_READER_RELEASE_MIGRATION = '0039_encrypt_legacy_deployment_passwords'

/**
 * Recorded only by releases whose processes read sealed MCP headers and SSO OIDC configs (every
 * published release from v0.9.84, SIM-1562).
 */
export const SEALED_MCP_SSO_READER_RELEASE_MIGRATION = '0041_seal_webhook_configs'

/**
 * How long after an upgrade from a release that cannot read these sealed values the backfills
 * wait, so a rolling deploy has replaced every such process before values are sealed.
 */
export const SEALED_READER_ROLLOUT_GRACE = '1 hour'

/**
 * How long one `migrate` run spends sealing before deferring the rest to the next run, so a
 * backfill never holds up a deploy. A rerun skips rows already sealed, so restarting costs a scan.
 */
export const MIGRATE_TIME_BUDGET_MS = 60_000

/**
 * Defers within the rollout grace after an upgrade from a release that cannot read sealed values,
 * and while that release's migration (`readerMigration`) has not run here at all (it deferred, so
 * readers may lag).
 */
export async function deferDuringReaderRollout(
  sql: Sql,
  readerMigration: string = SEALED_READER_RELEASE_MIGRATION
): Promise<void> {
  const [marker] = await sql<{ recent: boolean }[]>`
    SELECT applied_at > now() - ${SEALED_READER_ROLLOUT_GRACE}::interval AS recent
    FROM script_migrations WHERE name = ${readerMigration}
  `
  if (!marker || marker.recent) {
    throw new ScriptMigrationDeferred(
      `the first release that reads these sealed values has not migrated this database at least ${SEALED_READER_ROLLOUT_GRACE} ago`
    )
  }
}
