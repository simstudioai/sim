import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createLogger } from '@sim/logger'
import postgres from 'postgres'
import { retryOnLockTimeout } from './lock-timeout-retry'

/**
 * Push-managed databases (local, dev and the `push` integration path run `db:push`, which runs
 * this after every push) never receive the raw SQL that versioned migrations install, so no
 * `usage_log` change would reach the usage cost rollup there. This applies the current trigger
 * functions, the `usage_log` triggers that call them and the rollup's state row, read from
 * migration `0530_usage_log_cost_rollup.sql`, idempotently. On a migrated database every
 * statement replaces an object with its identical self, and the state row is left as it is.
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

/**
 * The function, trigger and state statements of the migration, read from it so the two cannot
 * drift: everything from the first function to the migration's closing COMMIT.
 */
function readTriggerSql(): string {
  const migration = readFileSync(
    fileURLToPath(new URL('../migrations/0530_usage_log_cost_rollup.sql', import.meta.url)),
    'utf8'
  )
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION log_usage_log_cost_insert')
  const end = migration.lastIndexOf('COMMIT;')
  if (start === -1 || end < start) {
    throw new Error('0530_usage_log_cost_rollup.sql no longer has the expected trigger section')
  }
  return migration.slice(start, end).replaceAll('--> statement-breakpoint', '')
}

try {
  const triggerSql = readTriggerSql()
  // One transaction, so the state row's empty-ledger check runs under the triggers' table lock.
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
