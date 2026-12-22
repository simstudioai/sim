import { task } from '@trigger.dev/sdk'
import { dispatchRun } from '@/lib/glean/import/dispatch'
import { GLEAN_IMPORT_TASK_ID } from '@/lib/glean/import/events'
import { workOnRun } from '@/lib/glean/import/run'

/**
 * How many of one organization's imports run at once: each is dispatched under its organization's key,
 * which gives every organization a queue of this size, so none waits behind another's. A run reads
 * three items at once, so at a second for each request ten runs take a third of what one Glean is
 * paced to, which leaves room for searches of it.
 */
const CONCURRENT_RUNS_PER_ORGANIZATION = 10

/**
 * One worker's share of one person's import. A worker that dies is replaced by the sweep, not retried
 * here. A file Glean hands over is held in memory several times over while its reply is decoded, so it
 * needs more than the default machine.
 */
export const gleanImportTask = task({
  id: GLEAN_IMPORT_TASK_ID,
  machine: 'medium-2x',
  maxDuration: 900,
  retry: { maxAttempts: 1 },
  queue: { name: GLEAN_IMPORT_TASK_ID, concurrencyLimit: CONCURRENT_RUNS_PER_ORGANIZATION },
  run: async ({ runId }: { runId: string }, { signal }) => {
    const result = await workOnRun(runId, { signal })
    if (result.next === 'continue') await dispatchRun(runId, result.resumeAt)
  },
})
