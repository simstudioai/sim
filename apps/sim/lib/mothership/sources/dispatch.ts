import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { getErrorMessage } from '@sim/utils/errors'
import { dispatchBackgroundTask } from '@/lib/core/async-jobs/background-task'
import {
  listDueAccounts,
  reportFreshness,
  syncAccountAccess,
} from '@/lib/mothership/sources/access-sync'
import { bindEligibleAccounts, sweepAccounts } from '@/lib/mothership/sources/accounts'
import { refreshDueItems } from '@/lib/mothership/sources/item-refresh'
import { hasDueSource } from '@/lib/mothership/sources/items'
import type { assistantAccessSyncTask } from '@/background/assistant-access-sync'
import type { assistantNodeRefreshTask } from '@/background/assistant-node-refresh'

const logger = createLogger('AssistantSourceDispatch')

export const ACCESS_SYNC_TASK_ID = 'assistant-access-sync'
export const NODE_REFRESH_TASK_ID = 'assistant-node-refresh'

/** The most accounts one sweep starts; the next sweep starts the rest. */
const ACCOUNTS_PER_SWEEP = 500
/** Accounts of one provider tenant to start at once, since they share its allowance. */
const ACCOUNTS_PER_TENANT = 10
const DISPATCHES_AT_ONCE = 10
/** How long one sweep clears up after withdrawn accounts; the next one goes on. */
const CLEARING_MS = 3 * 60_000
/** Until when one sweep binds the crawler to new accounts, after clearing up. */
const BINDING_UNTIL_MS = CLEARING_MS + 30_000
/** How long one sweep works in all, inside its cron call's timeout. The next starts the rest. */
const SWEEP_MS = 4 * 60_000
/** How long one refresh worker works. Four overlap when one starts each minute. */
export const REFRESH_WORK_MS = 4 * 60_000 - 10_000
/** Refresh workers at once, which share the queue of due items, whichever organization they belong to. */
export const CONCURRENT_REFRESHES = 4
let refreshesRunning = 0

/**
 * Listings at once across every organization, which bounds the database connections they hold: in
 * the task queue, and in this process where no task queue runs them.
 */
export const CONCURRENT_LISTINGS = 10
let listingsRunning = 0
const listingsWaiting: Array<() => void> = []
/** The accounts waiting or being listed in this process, so a sweep does not queue them again. */
const listingsQueued = new Set<string>()

/** Runs a listing in its turn, handing its place to the next one waiting when it ends. */
async function inTurn(work: () => Promise<void>): Promise<void> {
  if (listingsRunning < CONCURRENT_LISTINGS) listingsRunning++
  else await new Promise<void>((resolve) => listingsWaiting.push(resolve))
  try {
    await work()
  } finally {
    const next = listingsWaiting.shift()
    if (next) next()
    else listingsRunning--
  }
}

/** Starts listing an account, and says whether it could. One it could not stays due. */
async function startAccessSync(accountId: string, due: string): Promise<boolean> {
  try {
    await dispatchBackgroundTask<typeof assistantAccessSyncTask>(
      ACCESS_SYNC_TASK_ID,
      { accountId },
      {
        runInProcess: async () => {
          if (listingsQueued.has(accountId)) return
          listingsQueued.add(accountId)
          try {
            await inTurn(() => syncAccountAccess(accountId))
          } finally {
            listingsQueued.delete(accountId)
          }
        },
        /**
         * One start for each time an account comes due. A start can wait in the queue for hours
         * behind others, and the sweep would start it again meanwhile; past this, one that was lost
         * is started again while the account's evidence still counts.
         */
        trigger: {
          idempotencyKey: `${ACCESS_SYNC_TASK_ID}:${accountId}:${due}`,
          idempotencyKeyTTL: '6h',
        },
      }
    )
    return true
  } catch (error) {
    logger.error('An access sync could not be started', {
      accountId,
      error: getErrorMessage(error),
    })
    return false
  }
}

/** Lists a newly bound account right away. The sweep finds one this could not start. */
export async function dispatchAccessSync(accountId: string): Promise<void> {
  /** Each time its owner turns it on is a start of its own. */
  await startAccessSync(accountId, `bound:${Date.now()}`)
}

/**
 * Reports how close accounts are to lapsing, withdraws accounts that are no longer connected, binds
 * the crawler to new ones nobody opted out, then lists those that are due. Withdrawing goes before
 * listing, so what was found with a disconnected account stops being readable even while listings
 * cannot be started. Newly bound accounts start within the same caps as every other listing.
 */
export async function sweepAccessSyncs(): Promise<{
  withdrawn: number
  bound: number
  started: number
}> {
  const startedAt = Date.now()
  await reportFreshness().catch((error: unknown) =>
    logger.warn('Could not tell how close accounts are to lapsing', {
      error: getErrorMessage(error),
    })
  )
  const withdrawn = await sweepAccounts(startedAt + CLEARING_MS)
  /** Listings still start when no account can be bound this time. */
  const bound = await bindEligibleAccounts(startedAt + BINDING_UNTIL_MS).catch((error: unknown) => {
    logger.error('Could not bind the crawler to new accounts', { error: getErrorMessage(error) })
    return 0
  })
  const due = await listDueAccounts(ACCOUNTS_PER_SWEEP, ACCOUNTS_PER_TENANT)
  const results = await mapWithConcurrency(due, DISPATCHES_AT_ONCE, async ({ id, nextSyncAt }) =>
    Date.now() > startedAt + SWEEP_MS ? false : startAccessSync(id, nextSyncAt.toISOString())
  )
  return { withdrawn, bound, started: results.filter(Boolean).length }
}

/** Starts one more refresh worker when something is due. */
export async function sweepNodeRefreshes(): Promise<{ started: boolean }> {
  if (!(await hasDueSource())) return { started: false }
  const minute = Math.floor(Date.now() / 60_000)
  await dispatchBackgroundTask<typeof assistantNodeRefreshTask>(
    NODE_REFRESH_TASK_ID,
    {},
    {
      /** As many at once in this process as the task queue would run; a minute's start past them is skipped. */
      runInProcess: async () => {
        if (refreshesRunning >= CONCURRENT_REFRESHES) return
        refreshesRunning++
        try {
          /** As the task queue's run would be, it is stopped a little past its own end. */
          await refreshDueItems(
            Date.now() + REFRESH_WORK_MS,
            AbortSignal.timeout(REFRESH_WORK_MS + 60_000)
          )
        } finally {
          refreshesRunning--
        }
      },
      trigger: {
        idempotencyKey: `${NODE_REFRESH_TASK_ID}:${minute}`,
        idempotencyKeyTTL: '5m',
        /** One that waited for a worker longer than this has been replaced by the next. */
        ttl: '2m',
      },
    }
  )
  return { started: true }
}
