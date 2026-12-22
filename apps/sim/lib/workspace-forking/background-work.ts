import { backgroundWorkStatus } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, inArray, lte } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'

const logger = createLogger('ForkBackgroundWork')

/**
 * An active (pending/processing) row older than this is treated as abandoned: the
 * worker crashed or restarted before `finishBackgroundWork`, and a hard crash
 * (Trigger CRASHED / process death) fires no in-task hook. The outbox-processor cron
 * sweeps these via {@link reapStaleBackgroundWork}, marking them `failed` so the UI
 * surfaces the failure instead of spinning forever.
 */
const STALE_ACTIVE_MS = 30 * 60 * 1000

/** Terminal rows older than this are pruned by the cron so the audit trail stays bounded. */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Fail background-work rows stuck in an active state past {@link STALE_ACTIVE_MS}: the
 * worker crashed or restarted before writing a terminal status, and a hard crash has
 * no in-task hook to recover from. Marks them `failed` so the UI shows the failure
 * rather than an indefinitely-spinning banner. Touches ONLY `background_work_status`.
 * Returns the count reaped; invoked from the outbox-processor cron.
 */
export async function reapStaleBackgroundWork(executor: DbOrTx): Promise<number> {
  const now = new Date()
  const cutoff = new Date(now.getTime() - STALE_ACTIVE_MS)
  const reaped = await executor
    .update(backgroundWorkStatus)
    .set({
      status: 'failed',
      error: 'Background work did not finish in time (the worker may have restarted).',
      completedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        inArray(backgroundWorkStatus.status, ['pending', 'processing']),
        lte(backgroundWorkStatus.startedAt, cutoff)
      )
    )
    .returning({ id: backgroundWorkStatus.id })

  // Retention: the append-only fork audit trail would otherwise grow forever, so drop
  // terminal rows past the retention window. The Activity tab paginates separately.
  await executor
    .delete(backgroundWorkStatus)
    .where(
      and(
        inArray(backgroundWorkStatus.status, ['completed', 'completed_with_warnings', 'failed']),
        lte(backgroundWorkStatus.updatedAt, new Date(now.getTime() - RETENTION_MS))
      )
    )

  if (reaped.length > 0) {
    logger.warn('Reaped stale background-work rows', {
      count: reaped.length,
      thresholdMs: STALE_ACTIVE_MS,
    })
  }
  return reaped.length
}
