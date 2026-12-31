import { createLogger } from '@sim/logger'
import { getTransientDatabaseFailure } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { backoffWithJitter } from '@sim/utils/retry'

const logger = createLogger('ScriptMigrationRetry', { enabled: true, logLevel: 'INFO' })

const MAX_BATCH_ATTEMPTS = 5

/**
 * Runs one backfill batch, again when Postgres cancelled it. Servers write the same rows during a
 * migration in an order of their own, which can deadlock with a batch, and a busy table can time a
 * batch out. A cancelled batch wrote nothing, so it runs again whole.
 */
export async function retryTransientBatch<T>(batch: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await batch()
    } catch (error) {
      const failure = getTransientDatabaseFailure(error)
      if (attempt >= MAX_BATCH_ATTEMPTS || (failure !== 'capacity' && failure !== 'conflict')) {
        throw error
      }
      logger.warn('Backfill batch failed transiently, retrying', { attempt, failure })
      await sleep(backoffWithJitter(attempt, null, { baseMs: 200, maxMs: 5_000 }))
    }
  }
}
