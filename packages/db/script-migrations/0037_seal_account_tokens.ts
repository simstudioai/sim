import { account } from '@sim/db/schema'
import { MIGRATE_TIME_BUDGET_MS } from '@sim/db/script-migrations/sealing'
import { type ScriptMigration, ScriptMigrationDeferred } from '@sim/db/script-migrations/types'
import {
  readEncryptionKey,
  readEncryptionKeyOrNull,
  sealedTextContext,
  sealText,
  UNUSABLE_KEY_REASON,
} from '@sim/db/sealed-text'
import { createLogger } from '@sim/logger'
import { sealedKeyId, sealingKeyId } from '@sim/security/encryption'
import { isPostgresBatchTimeout } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import type { Sql } from 'postgres'

const logger = createLogger('AccountTokenSealing', { enabled: true, logLevel: 'INFO' })

interface AccountTokenSealingOptions {
  /**
   * The id the fleet logs at startup (`Secret sealing`). A pass refuses to start under any
   * other `ENCRYPTION_KEY`, so it can never seal rows with a key the fleet cannot open. Optional
   * only for a dry run.
   */
  expectedKeyId?: string
  /** Counts the rows that would change without writing any. */
  dryRun?: boolean
  batchSize?: number
  /** Pause after each batch that rewrote rows, which keeps the backfill off the write path's latency. */
  pauseMs?: number
  /** Stop, returning `done: false`, once a batch ends past this time (epoch ms). */
  deadline?: number
}

interface AccountTokenSealingResult {
  keyId: string
  scanned: number
  pending: number
  updated: number
  /** Rows left untouched because a token is sealed under another key. */
  foreignKey: number
  /** Whether the pass reached the end of the table (false: it stopped at its deadline; rerun it). */
  done: boolean
}

interface StoredTokens {
  id: string
  access_token: string | null
  refresh_token: string | null
}

const ACCESS_TOKEN_CONTEXT = sealedTextContext(account.accessToken)
const REFRESH_TOKEN_CONTEXT = sealedTextContext(account.refreshToken)

/**
 * Seals `account.access_token` and `account.refresh_token` values stored before writes were sealed.
 * Idempotent and resumable: a value already sealed is skipped, so a rerun only finishes what an
 * interrupted run left. Each row is rewritten only while it still holds the value this pass read,
 * so a refresh that rotates the chain concurrently wins, and `updated_at` is left alone because
 * the refresh path reads it as the chain version. Rows sealed under another key are skipped and
 * counted rather than failing the pass.
 */
export async function sealAccountTokens(
  sql: Sql,
  {
    expectedKeyId,
    dryRun = false,
    batchSize = 200,
    pauseMs = 100,
    deadline,
  }: AccountTokenSealingOptions
): Promise<AccountTokenSealingResult> {
  const keyId = sealingKeyId(readEncryptionKey())
  if ((!dryRun || expectedKeyId !== undefined) && expectedKeyId !== keyId) {
    throw new Error(
      `ENCRYPTION_KEY has key id ${keyId}, not the expected ${expectedKeyId ?? '(none)'}`
    )
  }
  const isForeign = (value: string | null) => {
    const sealedUnder = value === null ? null : sealedKeyId(value)
    return sealedUnder !== null && sealedUnder !== keyId
  }
  const convert = (value: string | null, context: string) =>
    value === null ? null : sealText(value, context)
  const result: AccountTokenSealingResult = {
    keyId,
    scanned: 0,
    pending: 0,
    updated: 0,
    foreignKey: 0,
    done: false,
  }
  let afterId = ''

  for (;;) {
    const rows = await sql<StoredTokens[]>`
      SELECT id, access_token, refresh_token FROM account
      WHERE id > ${afterId} AND (access_token IS NOT NULL OR refresh_token IS NOT NULL)
      ORDER BY id LIMIT ${batchSize}
    `
    if (rows.length === 0) {
      result.done = true
      break
    }
    afterId = rows[rows.length - 1].id
    result.scanned += rows.length

    const ownRows = rows.filter(
      (row) => !isForeign(row.access_token) && !isForeign(row.refresh_token)
    )
    result.foreignKey += rows.length - ownRows.length
    const changes = ownRows
      .map((row) => ({
        row,
        accessToken: convert(row.access_token, ACCESS_TOKEN_CONTEXT),
        refreshToken: convert(row.refresh_token, REFRESH_TOKEN_CONTEXT),
      }))
      .filter(
        ({ row, accessToken, refreshToken }) =>
          accessToken !== row.access_token || refreshToken !== row.refresh_token
      )
    result.pending += changes.length

    if (changes.length > 0 && !dryRun) {
      const updated = await sql.begin(async (tx) => {
        await tx`SELECT set_config('lock_timeout', '5s', true),
          set_config('statement_timeout', '30s', true)`
        return tx<{ id: string }[]>`
          UPDATE account
          SET access_token = change.access_token, refresh_token = change.refresh_token
          FROM unnest(
            ${changes.map((change) => change.row.id)}::text[],
            ${changes.map((change) => change.row.access_token)}::text[],
            ${changes.map((change) => change.row.refresh_token)}::text[],
            ${changes.map((change) => change.accessToken)}::text[],
            ${changes.map((change) => change.refreshToken)}::text[]
          ) AS change(id, stored_access_token, stored_refresh_token, access_token, refresh_token)
          WHERE account.id = change.id
            AND account.access_token IS NOT DISTINCT FROM change.stored_access_token
            AND account.refresh_token IS NOT DISTINCT FROM change.stored_refresh_token
          RETURNING account.id
        `
      })
      result.updated += updated.length
    }

    logger.info('Account token batch processed', { dryRun, afterId, ...result })
    if (pauseMs > 0 && changes.length > 0 && !dryRun) await sleep(pauseMs)
    if (deadline !== undefined && Date.now() >= deadline) break
  }

  return result
}

/** Recorded by the migrate step of v0.9.33, the first release whose processes read sealed tokens. */
const SEALED_READER_RELEASE_MIGRATION = '0036_archive_legacy_scheduled_jobs'

/**
 * How long after an upgrade from a release older than v0.9.33 the backfill waits, so a rolling
 * deploy has replaced every process that cannot read sealed tokens before all of them are sealed.
 */
const SEALED_READER_ROLLOUT_GRACE = '1 hour'

/**
 * Seals the account tokens stored before this deployment sealed its writes, during `migrate`.
 * Defers, leaving itself unrecorded, while the migrations container has no usable
 * `ENCRYPTION_KEY`, so it runs once an operator gives it one. Also defers within the rollout grace
 * after an upgrade from a release that cannot read sealed tokens, when a batch times out on a
 * lock, and once it has spent its time budget: the next run skips rows already sealed, which is
 * safer than failing or holding up the deploy over a backfill that reads never need.
 */
export const sealAccountTokensMigration: ScriptMigration = {
  name: '0037_seal_account_tokens',
  async up(sql) {
    if (!readEncryptionKeyOrNull()) throw new ScriptMigrationDeferred(UNUSABLE_KEY_REASON)
    const [marker] = await sql<{ recent: boolean }[]>`
      SELECT applied_at > now() - ${SEALED_READER_ROLLOUT_GRACE}::interval AS recent
      FROM script_migrations WHERE name = ${SEALED_READER_RELEASE_MIGRATION}
    `
    if (marker?.recent) {
      throw new ScriptMigrationDeferred(
        `v0.9.33, the first release that reads sealed tokens, migrated this database less than ${SEALED_READER_ROLLOUT_GRACE} ago`
      )
    }
    try {
      const result = await sealAccountTokens(sql, {
        expectedKeyId: sealingKeyId(readEncryptionKey()),
        deadline: Date.now() + MIGRATE_TIME_BUDGET_MS,
      })
      if (result.foreignKey > 0) {
        logger.warn('Account tokens sealed under another key were left as they are', result)
      }
      if (!result.done) {
        throw new ScriptMigrationDeferred(
          'sealing account tokens reached its time budget; the next run continues'
        )
      }
      logger.info('Account token backfill finished', result)
    } catch (error) {
      if (!isPostgresBatchTimeout(error)) throw error
      throw new ScriptMigrationDeferred('an account token batch hit its lock or statement timeout')
    }
  },
}
