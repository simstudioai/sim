import { task } from '@trigger.dev/sdk'
import { syncAccountAccess } from '@/lib/mothership/sources/access-sync'
import { ACCESS_SYNC_TASK_ID, CONCURRENT_LISTINGS } from '@/lib/mothership/sources/dispatch'

/**
 * Lists what one connected account can see. Its lease keeps an account to one worker, and one whose
 * listing did not finish is started again by the next sweep.
 */
export const assistantAccessSyncTask = task({
  id: ACCESS_SYNC_TASK_ID,
  /** Runs integration tools, which load the tool registry, and holds pages of what they read. */
  machine: 'medium-1x',
  maxDuration: 900,
  retry: { maxAttempts: 1 },
  queue: { name: ACCESS_SYNC_TASK_ID, concurrencyLimit: CONCURRENT_LISTINGS },
  run: ({ accountId }: { accountId: string }, { signal }) => syncAccountAccess(accountId, signal),
})
