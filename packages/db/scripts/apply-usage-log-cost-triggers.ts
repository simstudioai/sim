import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createLogger } from '@sim/logger'
import postgres from 'postgres'

/**
 * Push-managed databases (local, dev and the `push` integration path run `db:push`, which runs
 * this after every push) never receive the raw SQL that versioned migrations install, so no
 * `usage_log` change would reach the usage cost rollup there. This applies the current trigger
 * functions, the `usage_log` triggers that call them and the rollup's state row, read from
 * migration `0530_usage_log_cost_rollup.sql`, idempotently. On a migrated database every
 * statement replaces an object with its identical self, and the state row is left as it is.
 */
const logger = createLogger('UsageLogCostTriggers')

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
  // One transaction, so the state row's empty-ledger check runs under the triggers' table lock.
  await sql.begin((tx) => tx.unsafe(readTriggerSql()))
  logger.info('Usage log cost triggers applied')
} finally {
  await sql.end()
}
