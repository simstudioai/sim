import { task } from '@trigger.dev/sdk'
import { runQueuedDrain } from '@/ee/data-drains/lib/enqueue'
import { DATA_DRAIN_LIMITS } from '@/ee/data-drains/lib/limits'
import type { RunTrigger } from '@/ee/data-drains/lib/types'

interface RunDataDrainPayload {
  drainId: string
  trigger: RunTrigger
}

export const runDataDrainTask = task({
  id: 'run-data-drain',
  queue: { concurrencyLimit: 1 },
  maxDuration: DATA_DRAIN_LIMITS.hardDurationMs / 1000,
  retry: { maxAttempts: 3 },
  run: async ({ drainId, trigger }: RunDataDrainPayload, { signal }) =>
    runQueuedDrain(drainId, trigger, signal),
})
