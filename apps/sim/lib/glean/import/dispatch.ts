import { db } from '@sim/db'
import { sourceImport, sourceImportRun } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { eq } from 'drizzle-orm'
import { dispatchBackgroundTask } from '@/lib/core/async-jobs/background-task'
import { isTriggerAvailable } from '@/lib/core/config/trigger-availability'
import { GLEAN_IMPORT_TASK_ID } from '@/lib/glean/import/events'
import type { gleanImportTask } from '@/background/glean-import'

const logger = createLogger('GleanImportDispatch')

/** Runs one process works on at a time where there is no worker fleet. */
const MAX_INLINE_RUNS = 3
/** Head start over the runs the schedule started, which nobody is waiting for. */
const STARTED_BY_SOMEONE_PRIORITY_SECONDS = 24 * 60 * 60
let inlineRuns = 0

async function workInline(runId: string): Promise<void> {
  if (inlineRuns >= MAX_INLINE_RUNS) return
  inlineRuns++
  try {
    const { workOnRun } = await import('@/lib/glean/import/run')
    const result = await workOnRun(runId)
    if (result.next === 'continue') await dispatchRun(runId, result.resumeAt)
  } finally {
    inlineRuns--
  }
}

/** One task each time the run is waiting for a worker: asking twice in between starts it once. */
async function startWork(runId: string, resumeAt?: Date): Promise<void> {
  const [run] = await db
    .select({
      lease: sourceImportRun.lease,
      heartbeatAt: sourceImportRun.heartbeatAt,
      trigger: sourceImportRun.trigger,
      organizationId: sourceImport.organizationId,
    })
    .from(sourceImportRun)
    .innerJoin(sourceImport, eq(sourceImport.id, sourceImportRun.importId))
    .where(eq(sourceImportRun.id, runId))
  if (!run) return
  await dispatchBackgroundTask<typeof gleanImportTask>(
    GLEAN_IMPORT_TASK_ID,
    { runId },
    {
      runInProcess: () => workInline(runId),
      trigger: {
        idempotencyKey: `${GLEAN_IMPORT_TASK_ID}:${runId}:${run.lease}:${run.heartbeatAt.getTime()}`,
        idempotencyKeyTTL: '30m',
        concurrencyKey: run.organizationId,
        ...(run.trigger !== 'scheduled' && { priority: STARTED_BY_SOMEONE_PRIORITY_SECONDS }),
        ...(resumeAt && { delay: resumeAt }),
      },
    }
  )
}

/**
 * Gets a worker for a run, without waiting for what it does. Never throws: a run left without one
 * is found by the sweep, and one that gets two is worked on by the first.
 */
export async function dispatchRun(runId: string, resumeAt?: Date): Promise<void> {
  try {
    const waitMs = resumeAt && !isTriggerAvailable() ? resumeAt.getTime() - Date.now() : 0
    if (waitMs > 0) setTimeout(() => void dispatchRun(runId), waitMs + 1_000).unref()
    else await startWork(runId, resumeAt)
  } catch (error) {
    logger.error('Glean import run could not be given a worker', {
      runId,
      error: getErrorMessage(error),
    })
  }
}
