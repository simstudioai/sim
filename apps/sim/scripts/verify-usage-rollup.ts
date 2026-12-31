#!/usr/bin/env bun

/**
 * Compare the usage cost rollup with the ledger before turning on reads from it (SIM-1695,
 * SIM-1846).
 *
 * For the `--limit` payers with the most usage in the last 30 days, sums each one's two latest
 * Stripe periods, in total and week by week, and its last 30 days both ways, each comparison in one
 * statement, and prints every mismatch. Read-only. Exits 1 when a backfill is not complete, nothing
 * was compared, or any window differs, so only a clean run is followed by:
 *
 *   UPDATE usage_log_cost_rollup_state SET reads_enabled = true;
 *
 * Payers are chosen by summing the last 30 days of the ledger, and each comparison sums the
 * payer's ledger rows for the window, as reads did before the rollup, so run it off-peak with a
 * small limit first.
 *
 * Usage:
 *   cd apps/sim && DATABASE_URL=... bun scripts/verify-usage-rollup.ts [--limit=20]
 */

import { parseArgs } from 'node:util'
import { createLogger } from '@sim/logger'
import { verifyUsageRollup } from '@/lib/billing/usage-rollup/verify'

const logger = createLogger('UsageRollupVerifyScript', { enabled: true, logLevel: 'INFO' })

async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { limit: { type: 'string', default: '20' } },
  })
  const limit = Number(values.limit)
  if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer')

  const result = await verifyUsageRollup(limit)
  logger.info('Usage cost rollup verification', {
    backfillComplete: result.backfillComplete,
    readsEnabled: result.readsEnabled,
    compared: result.comparisons.length,
    mismatches: result.mismatches.length,
  })
  for (const mismatch of result.mismatches) {
    logger.error('Rollup differs from the ledger', { ...mismatch })
  }
  if (result.failure) {
    logger.error('Reads must stay on the ledger', { reason: result.failure })
    return 1
  }
  return 0
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    logger.error('Usage cost rollup verification failed', { error })
    process.exit(1)
  })
