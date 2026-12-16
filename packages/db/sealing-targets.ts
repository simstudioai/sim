import { createLogger } from '@sim/logger'
import { sealingKeyId } from '@sim/security/encryption'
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
  /** Whether the pass reached the end of its rows (false: resume from `lastId`). */
  done: boolean
  lastId?: string
  stoppedBy?: string
  /** The script migration this pass completed and recorded, if any. */
  recorded?: string
  counts: Record<string, unknown>
}

/** Records `name` as applied, as the script-migration runner does, so `migrate` skips it. */
export async function recordScriptMigration(sql: Sql, name: string): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS script_migrations (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `
  await sql`INSERT INTO script_migrations (name) VALUES (${name}) ON CONFLICT (name) DO NOTHING`
}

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
 * configs (0041). Refuses a key id other than `expectedKeyId`, sealing while this process writes
 * plaintext, and unsealing while it still seals. A `seal` pass that is not a dry run and finishes
 * all its rows records the script migration it stands for.
 */
export async function runSealingTarget(
  sql: Sql,
  target: SealingTarget,
  options: SealedJsonBackfillOptions & { expectedKeyId: string }
): Promise<SealingTargetResult> {
  const { mode, dryRun = false, expectedKeyId } = options
  const key = readEncryptionKey()
  const keyId = sealingKeyId(key)
  if (expectedKeyId !== keyId) {
    throw new Error(`ENCRYPTION_KEY has key id ${keyId}, not the expected ${expectedKeyId}`)
  }
  const refused = refusal(target, mode)
  if (refused && !dryRun) throw new Error(`Refusing to ${mode} ${target}: ${refused}`)

  let result: SealingTargetResult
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

  const migration = Object.hasOwn(MIGRATION_TARGETS, target)
    ? MIGRATION_TARGETS[target as keyof typeof MIGRATION_TARGETS]
    : undefined
  if (migration && mode === 'seal' && !dryRun && result.done && !result.stoppedBy) {
    await recordScriptMigration(sql, migration)
    result.recorded = migration
  }
  logger.info('Sealing target finished', { ...result, mode, dryRun })
  return result
}
