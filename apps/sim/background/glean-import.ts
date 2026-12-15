import { task } from '@trigger.dev/sdk'
import { dispatchRun } from '@/lib/glean/import/dispatch'
import { GLEAN_IMPORT_TASK_ID } from '@/lib/glean/import/events'
import { workOnRun } from '@/lib/glean/import/run'

/**
 * One worker's share of one person's import. The queue is how many people are imported at once;
 * everyone else waits in it. A worker that dies is replaced by the sweep, not retried here.
 */
export const gleanImportTask = task({
  id: GLEAN_IMPORT_TASK_ID,
  maxDuration: 900,
  retry: { maxAttempts: 1 },
  queue: { name: GLEAN_IMPORT_TASK_ID, concurrencyLimit: 20 },
  run: async ({ runId }: { runId: string }, { signal }) => {
    const result = await workOnRun(runId, { signal })
    if (result.next === 'continue') await dispatchRun(runId, result.resumeAt)
  },
})
