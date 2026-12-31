import { getPostgresCancellationReason } from '@sim/utils/errors'
import { sql } from 'drizzle-orm'
import { USAGE_LEDGER_STATEMENT_TIMEOUT_MS } from '@/lib/billing/constants'
import { DeadlineExceededError, withinDeadline } from '@/lib/core/utils/deadline'
import { DatabaseReadDeadlineError, withDatabaseReadRetry } from '@/lib/db/read-retry'
import type { DbClient, DbTransaction } from '@/lib/db/types'

/**
 * Runs one aggregate over a payer's usage ledger in a transaction of its own, sharing
 * {@link USAGE_LEDGER_STATEMENT_TIMEOUT_MS} across retries and statement execution. Pool wait
 * is deducted on acquisition; an exhausted budget refuses the read. `SET LOCAL` scopes the bound,
 * so it ends with the read and never reaches the pool. Every sum over a payer's billing period
 * reads through here, whether it admits a run, closes a cycle or previews a bill: a payer whose
 * period has grown past what one statement can sum within the bound fails at the database
 * instead of holding a connection without limit, and a caller that admits on the answer can
 * size its own deadline from the bound. Reads keyed to one execution or one stamped period
 * boundary, and the platform-wide admin analytics, are not period sums and read directly.
 */
export function readLedgerBounded<T>(
  executor: DbClient,
  read: (tx: DbTransaction) => Promise<T>,
  /** A tighter bound for a read that can do without its answer, such as a staff-only count. */
  budgetMs: number = USAGE_LEDGER_STATEMENT_TIMEOUT_MS
): Promise<T> {
  return withDatabaseReadRetry(
    (remainingMs) => {
      const attemptStartedAt = Date.now()
      return executor.transaction(
        async (tx) => {
          const timeoutMs = Math.floor((remainingMs ?? budgetMs) - (Date.now() - attemptStartedAt))
          if (timeoutMs <= 0) throw new DatabaseReadDeadlineError()
          await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${timeoutMs}ms'`))
          return read(tx)
        },
        { accessMode: 'read only' }
      )
    },
    { label: 'usage ledger', maxAttempts: 2, maxElapsedMs: budgetMs }
  )
}

/**
 * Waits at most `budgetMs` for `read`, counting the time queued for a pool connection, which
 * {@link readLedgerBounded} deducts from its statement budget only once it holds one. A read past
 * the budget rejects with {@link DatabaseReadDeadlineError}, which a billing read presents as
 * temporarily unavailable; the read itself is not cancelled and ends at its own statement timeout.
 */
export async function readWithinBudget<T>(read: () => Promise<T>, budgetMs: number): Promise<T> {
  try {
    return await withinDeadline(read, Date.now() + budgetMs)
  } catch (error) {
    if (error instanceof DeadlineExceededError) throw new DatabaseReadDeadlineError()
    throw error
  }
}

/**
 * How long a staff-only workflow run count may take before it is reported as unknown. Well inside
 * the admin proxy's request timeout, so a payer too large to count still gets its page.
 */
export const WORKFLOW_RUN_COUNT_BUDGET_MS = 5_000

/** Whether a {@link readLedgerBounded} read failed because it ran out of its budget. */
export function isLedgerReadOverBudget(error: unknown): boolean {
  return (
    error instanceof DatabaseReadDeadlineError ||
    getPostgresCancellationReason(error) === 'statement_timeout'
  )
}
