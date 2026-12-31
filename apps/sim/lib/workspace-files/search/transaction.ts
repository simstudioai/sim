import { sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import {
  FILE_SEARCH_LOCK_TIMEOUT_MS,
  FILE_SEARCH_STATEMENT_TIMEOUT_MS,
  FILE_SEARCH_TRANSACTION_GRACE_MS,
} from '@/lib/workspace-files/search/constants'

/**
 * PostgreSQL 16 uses statement and idle guards; PostgreSQL 17 also bounds total transaction time.
 * The transaction bound defaults past the statement deadline, so a slow statement is canceled and
 * the connection stays usable, rather than the transaction timeout ending the whole session first.
 */
export async function configureFileSearchTransaction(
  tx: DbTransaction,
  {
    statementTimeout = FILE_SEARCH_STATEMENT_TIMEOUT_MS,
    lockTimeout = FILE_SEARCH_LOCK_TIMEOUT_MS,
    transactionTimeout = statementTimeout + FILE_SEARCH_TRANSACTION_GRACE_MS,
  }: { statementTimeout?: number; lockTimeout?: number; transactionTimeout?: number } = {}
): Promise<void> {
  await tx.execute(sql`SELECT
    set_config('statement_timeout', ${`${statementTimeout}ms`}, true),
    set_config('lock_timeout', ${`${lockTimeout}ms`}, true),
    set_config(
      CASE WHEN current_setting('transaction_timeout', true) IS NULL
        THEN 'idle_in_transaction_session_timeout' ELSE 'transaction_timeout' END,
      ${`${transactionTimeout}ms`}, true
    )`)
}
