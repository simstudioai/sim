import { task } from '@trigger.dev/sdk'
import {
  CONCURRENT_REFRESHES,
  NODE_REFRESH_TASK_ID,
  REFRESH_WORK_MS,
} from '@/lib/mothership/sources/dispatch'
import { refreshDueItems } from '@/lib/mothership/sources/item-refresh'

export const assistantNodeRefreshTask = task({
  id: NODE_REFRESH_TASK_ID,
  /** Runs integration tools, which load the tool registry, and holds pages of what they read. */
  machine: 'medium-1x',
  maxDuration: 600,
  retry: { maxAttempts: 1 },
  queue: { name: NODE_REFRESH_TASK_ID, concurrencyLimit: CONCURRENT_REFRESHES },
  run: async (_payload: Record<string, never>, { signal }) => {
    await refreshDueItems(Date.now() + REFRESH_WORK_MS, signal)
  },
})
