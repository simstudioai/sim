import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createLogger } from '@sim/logger'
import postgres from 'postgres'
import { retryOnLockTimeout } from './lock-timeout-retry'

/**
 * Push-managed databases (local, dev and the `push` integration path run `db:push`, which runs
 * this after every push) never receive the raw SQL that versioned migrations install, so no
 * `usage_log` change would reach the usage cost rollup there. This applies the current trigger
 * functions, the `usage_log` triggers that call them and the rollup's state rows, read from the
 * migrations that define them, idempotently. On a migrated database the transaction leaves every
 * object as it was, and the state rows are not touched.
 */
const logger = createLogger('UsageLogCostTriggers')

/**
 * Replacing a trigger takes a lock on `usage_log` that queues every later write behind it, so each
 * attempt waits at most this long for it, and the next tries again after a backoff.
 */
const TRIGGER_LOCK_TIMEOUT = '5s'
const TRIGGER_LOCK_RETRY_BUDGET_MS = 5 * 60_000
const TRIGGER_LOCK_RETRY_BACKOFF = { baseMs: 1_000, maxMs: 15_000 } as const

const url = process.env.DATABASE_URL
if (!url) {
  throw new Error('Missing DATABASE_URL')
}

const sql = postgres(url, {
  max: 1,
  connect_timeout: 10,
  max_lifetime: null,
  onnotice: () => undefined,
  connection: { application_name: 'sim-usage-log-cost-triggers' },
})

/** Each migration that defines them, in order, with the first statement to apply from it. */
const TRIGGER_MIGRATIONS = [
  {
    file: '0530_usage_log_cost_rollup.sql',
    from: 'CREATE OR REPLACE FUNCTION log_usage_log_cost_insert',
  },
  { file: '0538_usage_log_cost_week_buckets.sql', from: 'LOCK TABLE usage_log ' },
] as const

/**
 * The function, trigger and state statements of the migrations, read from them so the two cannot
 * drift: everything from each one's first statement to its closing COMMIT.
 */
function readTriggerSql(): string {
  return TRIGGER_MIGRATIONS.map(({ file, from }) => {
    const migration = readFileSync(
      fileURLToPath(new URL(`../migrations/${file}`, import.meta.url)),
      'utf8'
    )
    const start = migration.indexOf(from)
    const end = migration.lastIndexOf('COMMIT;')
    if (start === -1 || end < start) {
      throw new Error(`${file} no longer has the expected trigger section`)
    }
    return migration.slice(start, end).replaceAll('--> statement-breakpoint', '')
  }).join('\n')
}

try {
  const triggerSql = readTriggerSql()
  // One transaction, so the state rows' empty-ledger checks run under the triggers' table lock.
  await retryOnLockTimeout(
    () =>
      sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL lock_timeout = '${TRIGGER_LOCK_TIMEOUT}'`)
        await tx.unsafe(triggerSql)
      }),
    {
      budgetMs: TRIGGER_LOCK_RETRY_BUDGET_MS,
      backoff: TRIGGER_LOCK_RETRY_BACKOFF,
      onRetry: ({ attempt, delayMs }) =>
        logger.warn('Usage log cost triggers hit the lock timeout, retrying', { attempt, delayMs }),
    }
  )
  logger.info('Usage log cost triggers applied')
} finally {
  await sql.end()
}
