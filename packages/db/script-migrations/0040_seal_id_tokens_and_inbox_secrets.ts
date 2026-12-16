import { account, mothershipInboxWebhook } from '@sim/db/schema'
import { type ScriptMigration, ScriptMigrationDeferred } from '@sim/db/script-migrations/types'
import {
  accountTokenSealingDisabledReason,
  openText,
  readEncryptionKey,
  sealedTextContext,
  sealText,
} from '@sim/db/sealed-text'
import { createLogger } from '@sim/logger'
import { isSealed, seal, sealedKeyId, sealingKeyId } from '@sim/security/encryption'
import { getPostgresCancellationReason } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import type { Sql } from 'postgres'

const logger = createLogger('SealedTextBackfill', { enabled: true, logLevel: 'INFO' })

/** A sealed text column a backfill rewrites in place. */
export interface SealedTextColumn {
  table: string
  column: string
  context: string
}

export const ID_TOKEN_COLUMN: SealedTextColumn = {
  table: 'account',
  column: 'id_token',
  context: sealedTextContext(account.idToken),
}

export const INBOX_SECRET_COLUMN: SealedTextColumn = {
  table: 'mothership_inbox_webhook',
  column: 'secret',
  context: sealedTextContext(mothershipInboxWebhook.secret),
}

interface SealedTextBackfillOptions {
  mode: 'seal' | 'unseal'
  /** The key id the fleet logs at startup; a pass refuses any other key. Optional for a dry run. */
  expectedKeyId?: string
  dryRun?: boolean
  batchSize?: number
  pauseMs?: number
  /** Stop, returning `done: false`, once a batch ends past this time (epoch ms). */
  deadline?: number
}

interface SealedTextBackfillResult {
  keyId: string
  scanned: number
  pending: number
  updated: number
  /** Rows left untouched because their value is sealed under another key. */
  foreignKey: number
  done: boolean
}

const identifier = (name: string) => `"${name.replace(/"/g, '""')}"`

/**
 * Rewrites one sealed text column into the sealed form (`seal`) or back to plaintext (`unseal`,
 * the rollback), as `0037_seal_account_tokens` does for account tokens. Idempotent and resumable;
 * each row is rewritten only while it still holds the value this pass read, so a concurrent writer
 * wins; a value sealed under another key is skipped and counted.
 */
export async function backfillSealedTextColumn(
  sql: Sql,
  target: SealedTextColumn,
  {
    mode,
    expectedKeyId,
    dryRun = false,
    batchSize = 500,
    pauseMs = 100,
    deadline,
  }: SealedTextBackfillOptions
): Promise<SealedTextBackfillResult> {
  const key = readEncryptionKey()
  const keyId = sealingKeyId(key)
  if ((!dryRun || expectedKeyId !== undefined) && expectedKeyId !== keyId) {
    throw new Error(
      `ENCRYPTION_KEY has key id ${keyId}, not the expected ${expectedKeyId ?? '(none)'}`
    )
  }
  const table = identifier(target.table)
  const column = identifier(target.column)
  /**
   * Seals a stored value, keeping one already sealed for this column under this key. An envelope
   * that does not open here (sealed for another column, or merely shaped like one) is sealed as the
   * plaintext it is, so the shape alone never lets a value through.
   */
  const sealStored = (stored: string) => {
    if (!isSealed(stored)) return sealText(stored, target.context)
    try {
      openText(stored, target.context)
      return stored
    } catch {
      return seal(stored, key, target.context)
    }
  }
  const result: SealedTextBackfillResult = {
    keyId,
    scanned: 0,
    pending: 0,
    updated: 0,
    foreignKey: 0,
    done: false,
  }
  let afterId = ''

  for (;;) {
    const rows = await sql.unsafe<{ id: string; stored: string }[]>(
      `SELECT id, ${column} AS stored FROM ${table}
       WHERE id > $1 AND ${column} IS NOT NULL ORDER BY id LIMIT $2`,
      [afterId, batchSize]
    )
    if (rows.length === 0) {
      result.done = true
      break
    }
    afterId = rows[rows.length - 1].id
    result.scanned += rows.length

    const changes: { id: string; stored: string; next: string }[] = []
    for (const row of rows) {
      const sealedUnder = sealedKeyId(row.stored)
      if (sealedUnder !== null && sealedUnder !== keyId) {
        result.foreignKey += 1
        continue
      }
      const next = mode === 'seal' ? sealStored(row.stored) : openText(row.stored, target.context)
      if (next !== row.stored) changes.push({ id: row.id, stored: row.stored, next })
    }
    result.pending += changes.length

    if (changes.length > 0 && !dryRun) {
      const updated = await sql.begin(async (tx) => {
        await tx`SELECT set_config('lock_timeout', '5s', true),
          set_config('statement_timeout', '30s', true)`
        return tx.unsafe<{ id: string }[]>(
          `UPDATE ${table} AS target SET ${column} = change.next
           FROM unnest($1::text[], $2::text[], $3::text[]) AS change(id, stored, next)
           WHERE target.id = change.id AND target.${column} = change.stored
           RETURNING target.id`,
          [
            changes.map((change) => change.id),
            changes.map((change) => change.stored),
            changes.map((change) => change.next),
          ]
        )
      })
      result.updated += updated.length
    }

    logger.info('Sealed text batch processed', { ...target, mode, dryRun, afterId, ...result })
    if (pauseMs > 0 && changes.length > 0 && !dryRun) await sleep(pauseMs)
    if (deadline !== undefined && Date.now() >= deadline) break
  }

  return result
}

/**
 * Copies each Shopify install's shop domain from `id_token` into `tenant_domain` where an older
 * release wrote the install without it. Runs before `id_token` is sealed, since it matches the
 * domain in SQL. Idempotent, and bounded to Shopify rows.
 */
export async function backfillShopifyTenantDomains(sql: Sql): Promise<number> {
  const rows = await sql.begin(async (tx) => {
    await tx`SELECT set_config('lock_timeout', '5s', true),
      set_config('statement_timeout', '30s', true)`
    return tx`
      UPDATE account SET tenant_domain = lower(id_token)
      WHERE provider_id = 'shopify'
        AND tenant_domain IS NULL
        AND id_token ~* '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.myshopify\\.com$'
      RETURNING id
    `
  })
  return rows.length
}

/**
 * Recorded by the migrate step of the first release whose processes read sealed id tokens, inbox
 * secrets and workflow secrets (SIM-1390, SIM-1392).
 */
export const SEALED_READER_RELEASE_MIGRATION = '0039_encrypt_legacy_deployment_passwords'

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

/** The lock and statement timeouts a batch sets on itself; either leaves the rest for the next run. */
export const BATCH_TIMEOUTS = new Set(['lock_timeout', 'statement_timeout'])

/** Runs `work`, turning a lock or statement timeout into a deferral of the whole migration. */
async function deferOnBatchTimeout<T>(label: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    const reason = getPostgresCancellationReason(error)
    if (!reason || !BATCH_TIMEOUTS.has(reason)) throw error
    throw new ScriptMigrationDeferred(`a ${label} batch hit its ${reason}`)
  }
}

/**
 * Defers within the rollout grace after an upgrade from a release that cannot read sealed values,
 * and while that release's migration has not run here at all (it deferred, so readers may lag).
 */
export async function deferDuringReaderRollout(sql: Sql): Promise<void> {
  const [marker] = await sql<{ recent: boolean }[]>`
    SELECT applied_at > now() - ${SEALED_READER_ROLLOUT_GRACE}::interval AS recent
    FROM script_migrations WHERE name = ${SEALED_READER_RELEASE_MIGRATION}
  `
  if (!marker || marker.recent) {
    throw new ScriptMigrationDeferred(
      `the first release that reads these sealed values has not migrated this database at least ${SEALED_READER_ROLLOUT_GRACE} ago`
    )
  }
}

/**
 * During `migrate`: records each Shopify install's `tenant_domain`, then seals `account.id_token`
 * and `mothership_inbox_webhook.secret`. Both columns follow `ENCRYPT_ACCOUNT_TOKENS`, so this
 * defers, unrecorded, while that opts out or no usable key is set; it also defers within the
 * reader rollout grace, past its time budget, and when a batch times out on a lock, resuming on
 * the next run.
 */
export const sealIdTokensAndInboxSecretsMigration: ScriptMigration = {
  name: '0040_seal_id_tokens_and_inbox_secrets',
  async up(sql) {
    const shopifyDomains = await deferOnBatchTimeout('Shopify tenant domain', () =>
      backfillShopifyTenantDomains(sql)
    )
    if (shopifyDomains > 0) logger.info('Shopify tenant domains recorded', { shopifyDomains })

    const disabledReason = accountTokenSealingDisabledReason()
    if (disabledReason) {
      throw new ScriptMigrationDeferred(`sealed text writes are unsealed: ${disabledReason}`)
    }
    await deferDuringReaderRollout(sql)
    const expectedKeyId = sealingKeyId(readEncryptionKey())
    const deadline = Date.now() + MIGRATE_TIME_BUDGET_MS
    try {
      for (const target of [ID_TOKEN_COLUMN, INBOX_SECRET_COLUMN]) {
        const result = await backfillSealedTextColumn(sql, target, {
          mode: 'seal',
          expectedKeyId,
          deadline,
        })
        if (!result.done) {
          throw new ScriptMigrationDeferred(
            `sealing ${target.table}.${target.column} used this run's ${MIGRATE_TIME_BUDGET_MS / 1000}s budget; the next run resumes`
          )
        }
        if (result.foreignKey > 0) {
          logger.warn('Values sealed under another key were left as they are', {
            ...target,
            ...result,
          })
        }
        logger.info('Sealed text backfill finished', { ...target, ...result })
      }
    } catch (error) {
      if (error instanceof ScriptMigrationDeferred) throw error
      const reason = getPostgresCancellationReason(error)
      if (!reason || !BATCH_TIMEOUTS.has(reason)) throw error
      throw new ScriptMigrationDeferred(`a sealed text batch hit its ${reason}`)
    }
  },
}
