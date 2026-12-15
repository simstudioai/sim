import { db } from '@sim/db'
import { gleanImportRun } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { eq } from 'drizzle-orm'
import { isTriggerDevEnabled } from '@/lib/core/config/env-flags'
import { runDetached } from '@/lib/core/utils/background'
import { GLEAN_IMPORT_TASK_ID } from '@/lib/glean/import/events'
import type { gleanImportTask } from '@/background/glean-import'

const logger = createLogger('GleanImportDispatch')

/** Runs one process works on at a time where there is no worker fleet. */
const MAX_INLINE_RUNS = 3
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
async function triggerWork(runId: string, resumeAt?: Date): Promise<void> {
  const [run] = await db
    .select({ lease: gleanImportRun.lease, heartbeatAt: gleanImportRun.heartbeatAt })
    .from(gleanImportRun)
    .where(eq(gleanImportRun.id, runId))
  if (!run) return
  const [{ tasks }, { resolveTriggerRegion }] = await Promise.all([
    import('@trigger.dev/sdk'),
    import('@/lib/core/async-jobs/region'),
  ])
  await tasks.trigger<typeof gleanImportTask>(
    GLEAN_IMPORT_TASK_ID,
    { runId },
    {
      idempotencyKey: `${GLEAN_IMPORT_TASK_ID}:${runId}:${run.lease}:${run.heartbeatAt.getTime()}`,
      idempotencyKeyTTL: '30m',
      region: await resolveTriggerRegion(),
      ...(resumeAt && { delay: resumeAt }),
    }
  )
}

/**
 * Gets a worker for a run, without waiting for what it does. Never throws: a run left without one
 * is found by the sweep, and one that gets two is worked on by the first.
 */
export async function dispatchRun(runId: string, resumeAt?: Date): Promise<void> {
  try {
    if (isTriggerDevEnabled) {
      await triggerWork(runId, resumeAt)
      return
    }
    const waitMs = resumeAt ? resumeAt.getTime() - Date.now() : 0
    if (waitMs > 0) setTimeout(() => void dispatchRun(runId), waitMs + 1_000).unref()
    else runDetached('glean-import-run', () => workInline(runId))
  } catch (error) {
    logger.error('Glean import run could not be given a worker', {
      runId,
      error: getErrorMessage(error),
    })
  }
}
