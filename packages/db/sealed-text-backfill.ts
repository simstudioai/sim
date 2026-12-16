import { createLogger } from '@sim/logger'
import { isSealed, seal, sealedKeyId, sealingKeyId, unseal } from '@sim/security/encryption'
import { getPostgresCancellationReason, isPostgresBatchTimeout } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import type { Sql } from 'postgres'
import { account, mothershipInboxWebhook } from './schema'
import { sealedTextContext } from './sealed-text'

const logger = createLogger('SealedTextBackfill', { enabled: true, logLevel: 'INFO' })

/** Quotes a table or column name for the raw SQL a backfill builds. */
export const quoteIdentifier = (name: string) => `"${name.replace(/"/g, '""')}"`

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
  /** The key to seal with, which the caller has checked against the fleet's key id. */
  key: Buffer
  dryRun?: boolean
  batchSize?: number
  pauseMs?: number
  /** Stop, returning `done: false`, once a batch ends past this time (epoch ms). */
  deadline?: number
  /**
   * Return `done: false` instead of throwing when a batch hits its lock or statement timeout. Every
   * pass skips rows already in the target form, so the next run starts over cheaply.
   */
  stopOnTimeout?: boolean
}

export interface SealedTextBackfillResult {
  scanned: number
  pending: number
  updated: number
  /** Rows left untouched because their value is sealed under another key. */
  foreignKey: number
  done: boolean
  /** Why a pass stopped early (`deadline`, or the Postgres timeout a batch hit). */
  stoppedBy?: string
}

/**
 * Rewrites one sealed text column into the sealed form (`seal`) or back to plaintext (`unseal`,
 * the rollback), as `0037_seal_account_tokens` does for account tokens. Idempotent; each row is
 * rewritten only while it still holds the value this pass read, so a concurrent writer wins; a
 * value sealed under another key is skipped and counted.
 */
export async function backfillSealedTextColumn(
  sql: Sql,
  target: SealedTextColumn,
  {
    mode,
    key,
    dryRun = false,
    batchSize = 500,
    pauseMs = 100,
    deadline,
    stopOnTimeout = false,
  }: SealedTextBackfillOptions
): Promise<SealedTextBackfillResult> {
  const keyId = sealingKeyId(key)
  const table = quoteIdentifier(target.table)
  const column = quoteIdentifier(target.column)
  /**
   * Seals a stored value, keeping one already sealed for this column under this key. An envelope
   * that does not open here (sealed for another column, or merely shaped like one) is sealed as the
   * plaintext it is, so the shape alone never lets a value through.
   */
  const sealStored = (stored: string) => {
    if (isSealed(stored)) {
      try {
        unseal(stored, key, target.context)
        return stored
      } catch {}
    }
    return seal(stored, key, target.context)
  }
  const openStored = (stored: string) =>
    isSealed(stored) ? unseal(stored, key, target.context) : stored
  const result: SealedTextBackfillResult = {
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
      const next = mode === 'seal' ? sealStored(row.stored) : openStored(row.stored)
      if (next !== row.stored) changes.push({ id: row.id, stored: row.stored, next })
    }
    result.pending += changes.length

    if (changes.length > 0 && !dryRun) {
      try {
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
      } catch (error) {
        if (!stopOnTimeout || !isPostgresBatchTimeout(error)) throw error
        result.stoppedBy = getPostgresCancellationReason(error)
        break
      }
    }

    logger.info('Sealed text batch processed', { ...target, mode, dryRun, afterId, ...result })
    if (pauseMs > 0 && changes.length > 0 && !dryRun) await sleep(pauseMs)
    if (deadline !== undefined && Date.now() >= deadline) {
      result.stoppedBy = 'deadline'
      break
    }
  }

  return result
}

const SHOPIFY_DOMAIN = '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.myshopify\\.com$'

/**
 * Copies each Shopify install's shop domain from `id_token` into `tenant_domain` where an older
 * release wrote the install without it (a dry run counts those installs). Runs before `id_token`
 * is sealed, since it matches the domain in SQL. Idempotent, and bounded to Shopify rows.
 */
export async function backfillShopifyTenantDomains(
  sql: Sql,
  { dryRun = false }: { dryRun?: boolean } = {}
): Promise<number> {
  if (dryRun) {
    const [{ count }] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM account
      WHERE provider_id = 'shopify' AND tenant_domain IS NULL AND id_token ~* ${SHOPIFY_DOMAIN}`
    return count
  }
  const rows = await sql.begin(async (tx) => {
    await tx`SELECT set_config('lock_timeout', '5s', true),
      set_config('statement_timeout', '30s', true)`
    return tx`
      UPDATE account SET tenant_domain = lower(id_token)
      WHERE provider_id = 'shopify' AND tenant_domain IS NULL AND id_token ~* ${SHOPIFY_DOMAIN}
      RETURNING id
    `
  })
  return rows.length
}
