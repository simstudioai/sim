import { createLogger } from '@sim/logger'
import { sealingKeyId } from '@sim/security/encryption'
import { getPostgresErrorCode } from '@sim/utils/errors'
import type { Sql } from 'postgres'
import {
  encryptLegacyDeploymentPasswordsMigration,
  encryptLegacyPasswords,
  PASSWORD_TABLES,
} from './script-migrations/0039_encrypt_legacy_deployment_passwords'
import {
  backfillSealedTextColumn,
  backfillShopifyTenantDomains,
  ID_TOKEN_COLUMN,
  INBOX_SECRET_COLUMN,
  sealIdTokensAndInboxSecretsMigration,
} from './script-migrations/0040_seal_id_tokens_and_inbox_secrets'
import { sealWebhookConfigsMigration } from './script-migrations/0041_seal_webhook_configs'
import { workflowSecretSealingDisabledReason } from './sealed-json'
import {
  backfillSealedJsonColumn,
  type SealedJsonBackfillOptions,
  type WORKFLOW_SECRET_TARGETS,
  workflowSecretTarget,
} from './sealed-json-backfill'
import { accountTokenSealingDisabledReason, readEncryptionKey } from './sealed-text'

const logger = createLogger('SealingTargets', { enabled: true, logLevel: 'INFO' })

/**
 * Passes that do the work of a script migration needing `ENCRYPTION_KEY`, for a deployment whose
 * migrator does not have the key (hosted Sim runs `migrate` without it, so those migrations defer
 * there). A pass that finishes records its migration, so later `migrate` runs skip it.
 */
const MIGRATION_TARGETS = {
  deployment_passwords: encryptLegacyDeploymentPasswordsMigration.name,
  id_tokens_and_inbox_secrets: sealIdTokensAndInboxSecretsMigration.name,
  webhook_configs: sealWebhookConfigsMigration.name,
} as const

export type SealingTarget = keyof typeof WORKFLOW_SECRET_TARGETS | keyof typeof MIGRATION_TARGETS

export function isSealingTarget(name: string): name is SealingTarget {
  return Object.hasOwn(MIGRATION_TARGETS, name) || workflowSecretTarget(name) !== undefined
}

export interface SealingTargetResult {
  target: SealingTarget
  /** The id of the key this process seals with. */
  keyId: string
  /** Whether the pass reached the end of its rows (false: resume from `lastId`). */
  done: boolean
  lastId?: string
  stoppedBy?: string
  /** The script migration this target stands for, if any. */
  migration?: string
  /** Whether this pass recorded `migration` as applied. */
  markerRecorded: boolean
  /**
   * Why a seal pass did not record `migration` and what records it, or why an unseal pass could
   * not clear it.
   */
  markerNote?: string
  counts: Record<string, unknown>
}

export type ScriptMigrationMarkerWrite = { written: true } | { written: false; note: string }

/** Postgres refused the role the write, or `migrate` never created the table. */
const MARKER_WRITE_REFUSALS = new Set(['42501', '42P01'])

/**
 * Runs `statement` (shown to the operator as `display`) on `script_migrations`. Runs under the app's
 * database role, which may not be allowed to write that table: the refusal is reported, with the
 * statement to run as the migrator, rather than failing a pass whose work is committed.
 */
async function writeScriptMigrationMarker(
  write: () => Promise<unknown>,
  name: string,
  display: string
): Promise<ScriptMigrationMarkerWrite> {
  try {
    await write()
    return { written: true }
  } catch (error) {
    const code = getPostgresErrorCode(error)
    if (!code || !MARKER_WRITE_REFUSALS.has(code)) throw error
    logger.warn('Could not update the script migration marker; run the statement as the migrator', {
      migration: name,
      code,
      statement: display,
    })
    return {
      written: false,
      note: `this database role cannot update script_migrations (${code}); run as the migrator: ${display}`,
    }
  }
}

/** Records `name` as applied, as the script-migration runner does, so `migrate` skips it. */
export function recordScriptMigration(sql: Sql, name: string): Promise<ScriptMigrationMarkerWrite> {
  return writeScriptMigrationMarker(
    () => sql`INSERT INTO script_migrations (name) VALUES (${name}) ON CONFLICT (name) DO NOTHING`,
    name,
    `INSERT INTO script_migrations (name) VALUES ('${name}') ON CONFLICT (name) DO NOTHING;`
  )
}

/**
 * Forgets that `name` ran, before an unseal pass turns its rows back to plaintext, so `migrate`
 * seals them again once sealing is turned back on.
 */
export function clearScriptMigration(sql: Sql, name: string): Promise<ScriptMigrationMarkerWrite> {
  return writeScriptMigrationMarker(
    () => sql`DELETE FROM script_migrations WHERE name = ${name}`,
    name,
    `DELETE FROM script_migrations WHERE name = '${name}';`
  )
}

/** Targets whose passes rescan from the start, skipping rows already done, instead of resuming. */
const RESTART_TARGETS: ReadonlySet<SealingTarget> = new Set([
  'deployment_passwords',
  'id_tokens_and_inbox_secrets',
])

/** Why `mode` cannot run on `target` in this process, or null when it can. */
function refusal(target: SealingTarget, mode: 'seal' | 'unseal'): string | null {
  if (target === 'deployment_passwords') {
    return mode === 'unseal' ? 'deployment passwords have no unseal mode' : null
  }
  const disabled =
    target === 'id_tokens_and_inbox_secrets'
      ? accountTokenSealingDisabledReason()
      : workflowSecretSealingDisabledReason()
  if (mode === 'seal' && disabled) return `${disabled} here, so writers still store plaintext`
  if (mode === 'unseal' && !disabled) return 'this process still seals on write'
  return null
}

/**
 * Runs one sealing pass: a workflow table (see `WORKFLOW_SECRET_TARGETS`), legacy deployment
 * passwords (0039), Shopify tenant domains with id tokens and inbox secrets (0040), or webhook
 * configs (0041). Refuses a key id other than `expectedKeyId` (which a dry run may omit, to learn
 * the key id), sealing while this process writes plaintext, unsealing (dry run included) while it
 * still seals, and `afterId` on a target that restarts instead of resuming. An unseal pass first
 * clears the migration it stands for, so `migrate` seals again once sealing is back on. A
 * `seal` pass that is not a dry run, started at the first row, and finished every row records the
 * script migration it stands for; a resumed pass never saw the rows before `afterId`, so it does not.
 */
export async function runSealingTarget(
  sql: Sql,
  target: SealingTarget,
  options: SealedJsonBackfillOptions
): Promise<SealingTargetResult> {
  const { mode, dryRun = false, expectedKeyId } = options
  const key = readEncryptionKey()
  const keyId = sealingKeyId(key)
  if ((!dryRun || expectedKeyId !== undefined) && expectedKeyId !== keyId) {
    throw new Error(
      `ENCRYPTION_KEY has key id ${keyId}, not the expected ${expectedKeyId ?? '(none)'}`
    )
  }
  const refused = refusal(target, mode)
  if (refused && (!dryRun || mode === 'unseal')) {
    throw new Error(`Refusing to ${mode} ${target}: ${refused}`)
  }
  if (RESTART_TARGETS.has(target) && options.afterId !== undefined) {
    throw new Error(
      `${target} takes no afterId: run it again from the start, which skips rows already done`
    )
  }

  const migration = Object.hasOwn(MIGRATION_TARGETS, target)
    ? MIGRATION_TARGETS[target as keyof typeof MIGRATION_TARGETS]
    : undefined
  const marker: Pick<SealingTargetResult, 'migration' | 'markerRecorded' | 'markerNote'> = {
    migration,
    markerRecorded: false,
  }
  if (migration && mode === 'unseal' && !dryRun) {
    const cleared = await clearScriptMigration(sql, migration)
    if (!cleared.written) marker.markerNote = cleared.note
  }

  let result: Omit<SealingTargetResult, 'keyId' | 'markerRecorded'>
  if (target === 'deployment_passwords') {
    const counts: Record<string, unknown> = {}
    for (const table of PASSWORD_TABLES) {
      counts[table] = await encryptLegacyPasswords(sql, table, key, {
        batchSize: options.batchSize,
        dryRun,
      })
    }
    result = { target, done: true, counts }
  } else if (target === 'id_tokens_and_inbox_secrets') {
    const counts: Record<string, unknown> = {}
    if (mode === 'seal' && !dryRun) counts.shopifyDomains = await backfillShopifyTenantDomains(sql)
    let done = true
    for (const column of [ID_TOKEN_COLUMN, INBOX_SECRET_COLUMN]) {
      const columnResult = await backfillSealedTextColumn(sql, column, {
        mode,
        expectedKeyId,
        dryRun,
        batchSize: options.batchSize,
        deadline: options.deadline,
      })
      counts[`${column.table}.${column.column}`] = columnResult
      done &&= columnResult.done
    }
    result = { target, done, counts }
  } else {
    const column = workflowSecretTarget(target)
    if (!column) throw new Error(`Unknown sealing target ${String(target)}`)
    const { done, lastId, stoppedBy, ...counts } = await backfillSealedJsonColumn(
      sql,
      column,
      options
    )
    result = { target, done, lastId, stoppedBy, counts }
  }

  if (migration && mode === 'seal' && !dryRun) {
    if (!result.done || result.stoppedBy) {
      marker.markerNote = RESTART_TARGETS.has(target)
        ? 'pass stopped before its last row: run it again from the start'
        : 'pass stopped before its last row: resume from lastId'
    } else if (options.afterId !== undefined) {
      marker.markerNote = 'resumed run: run one full pass, without afterId, to record'
    } else {
      const recorded = await recordScriptMigration(sql, migration)
      marker.markerRecorded = recorded.written
      if (!recorded.written) marker.markerNote = recorded.note
    }
  }
  const finished: SealingTargetResult = { ...result, keyId, ...marker }
  logger.info('Sealing target finished', { ...finished, mode, dryRun })
  return finished
}
