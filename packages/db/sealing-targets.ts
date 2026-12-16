import { createLogger } from '@sim/logger'
import { sealingKeyId } from '@sim/security/encryption'
import { getPostgresCancellationReason, isPostgresBatchTimeout } from '@sim/utils/errors'
import type { Sql } from 'postgres'
import {
  encryptLegacyPasswords,
  PASSWORD_TABLES,
} from './script-migrations/0039_encrypt_legacy_deployment_passwords'
import { workflowSecretSealingDisabledReason } from './sealed-json'
import {
  backfillSealedJsonColumn,
  type SealedJsonBackfillOptions,
  WORKFLOW_SECRET_TARGETS,
  type WorkflowSecretTarget,
} from './sealed-json-backfill'
import { accountTokenSealingDisabledReason, readEncryptionKey } from './sealed-text'
import {
  backfillSealedTextColumn,
  backfillShopifyTenantDomains,
  ID_TOKEN_COLUMN,
  INBOX_SECRET_COLUMN,
} from './sealed-text-backfill'

const logger = createLogger('SealingTargets', { enabled: true, logLevel: 'INFO' })

/**
 * Every sealing pass, in the order a full run takes them: legacy deployment passwords (0039's
 * work), Shopify tenant domains with id tokens and inbox secrets (0040's), then the workflow
 * tables, webhook configs (0041's) first. Hosted `migrate` runs without `ENCRYPTION_KEY`, so those
 * migrations defer there and these passes do their work; every pass is idempotent.
 */
export const SEALING_TARGETS = [
  'deployment_passwords',
  'id_tokens_and_inbox_secrets',
  ...(Object.keys(WORKFLOW_SECRET_TARGETS) as WorkflowSecretTarget[]),
] as const

export type SealingTarget = (typeof SEALING_TARGETS)[number]

/** Passes that rescan from the first row, skipping rows already done, instead of resuming. */
const RESTART_TARGETS: ReadonlySet<SealingTarget> = new Set([
  'deployment_passwords',
  'id_tokens_and_inbox_secrets',
])

export function isSealingTarget(name: string): name is SealingTarget {
  return (SEALING_TARGETS as readonly string[]).includes(name)
}

export interface SealingTargetResult {
  target: SealingTarget
  /** The id of the key this process seals with. */
  keyId: string
  /** Whether the pass reached the end of its rows (false: resume from `lastId`, if given). */
  done: boolean
  /** Rows a dry run would change (or a real run changed). */
  pending: number
  lastId?: string
  stoppedBy?: string
  counts: Record<string, unknown>
}

/** Why `mode` cannot run on `target` in this process, or null when it can. */
export function sealingRefusal(target: SealingTarget, mode: 'seal' | 'unseal'): string | null {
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
 * Runs one sealing pass. Refuses a key id other than `expectedKeyId` (which a dry run may omit, to
 * learn the key id), sealing while this process writes plaintext, unsealing (dry run included)
 * while it still seals, and `afterId` on a pass that reruns from the first row instead.
 */
export async function runSealingTarget(
  sql: Sql,
  target: SealingTarget,
  options: Omit<SealedJsonBackfillOptions, 'key'> & { expectedKeyId?: string }
): Promise<SealingTargetResult> {
  const { mode, dryRun = false, expectedKeyId } = options
  const key = readEncryptionKey()
  const keyId = sealingKeyId(key)
  if ((!dryRun || expectedKeyId !== undefined) && expectedKeyId !== keyId) {
    throw new Error(
      `ENCRYPTION_KEY has key id ${keyId}, not the expected ${expectedKeyId ?? '(none)'}`
    )
  }
  const refused = sealingRefusal(target, mode)
  if (refused && (!dryRun || mode === 'unseal')) {
    throw new Error(`Refusing to ${mode} ${target}: ${refused}`)
  }
  if (RESTART_TARGETS.has(target) && options.afterId !== undefined) {
    throw new Error(
      `${target} takes no afterId: run it again from the start, which skips rows already done`
    )
  }

  let result: SealingTargetResult
  if (target === 'deployment_passwords') {
    const counts: Record<string, unknown> = {}
    let pending = 0
    for (const table of PASSWORD_TABLES) {
      const tableResult = await encryptLegacyPasswords(sql, table, key, {
        batchSize: options.batchSize,
        dryRun,
      })
      counts[table] = tableResult
      pending += tableResult.encrypted
    }
    result = { target, keyId, done: true, pending, counts }
  } else if (target === 'id_tokens_and_inbox_secrets') {
    const counts: Record<string, unknown> = {}
    result = { target, keyId, done: true, pending: 0, counts }
    if (mode === 'seal') {
      try {
        counts.shopifyDomains = await backfillShopifyTenantDomains(sql, { dryRun })
      } catch (error) {
        if (!options.stopOnTimeout || !isPostgresBatchTimeout(error)) throw error
        result = { ...result, done: false, stoppedBy: getPostgresCancellationReason(error) }
      }
    }
    for (const column of result.done ? [ID_TOKEN_COLUMN, INBOX_SECRET_COLUMN] : []) {
      const columnResult = await backfillSealedTextColumn(sql, column, {
        mode,
        key,
        dryRun,
        batchSize: options.batchSize,
        pauseMs: options.pauseMs,
        deadline: options.deadline,
        stopOnTimeout: options.stopOnTimeout,
      })
      counts[`${column.table}.${column.column}`] = columnResult
      result.pending += columnResult.pending
      if (!columnResult.done) {
        result = { ...result, done: false, stoppedBy: columnResult.stoppedBy }
        break
      }
    }
  } else {
    const { done, pending, lastId, stoppedBy, ...counts } = await backfillSealedJsonColumn(
      sql,
      WORKFLOW_SECRET_TARGETS[target],
      { ...options, key }
    )
    result = { target, keyId, done, pending, lastId, stoppedBy, counts }
  }

  logger.info('Sealing target finished', { ...result, mode, dryRun })
  return result
}
