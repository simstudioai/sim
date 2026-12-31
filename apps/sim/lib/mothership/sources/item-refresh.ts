/**
 * Keeps the assistant's memory in step with the items crawling-bound accounts can see. Every place
 * and document is a row of `assistant_source_item`, whose `refreshAt` makes the table a queue.
 *
 * **Leases.** A worker claims up to 40 due items of one source (an organization's provider tenant)
 * for 10 minutes, and finishes each with when it is next due. Anything that asks for an item while a
 * worker holds it, a listing, a read or a retag of its place, is kept: finishing never moves such an
 * item later. What a worker does not reach is let go as it was.
 *
 * **Access.** Who can open an item is the active accounts observed seeing it; where a provider lists
 * a place's documents (`discover`), a document is seen by whoever sees its place, and only a listing
 * shows who sees a place. What the memory was last given is `deliveredAccess`, a hash of those
 * accounts and their epochs, so an account withdrawn and taken in again counts as new. A document
 * whose access alone changed is retagged, one nobody can open is removed, and a changed one is read
 * once, by the least recently used account that can, and saved. Everything a batch delivers says it
 * was observed when the batch loaded its observers, so a withdrawal sent meanwhile wins.
 *
 * **Answers.** When an item is looked at again after a `stale` answer, a `refused` removal or
 * retag, or a `missing` one, and what is recorded of it, is decided by `afterAnswer` in `batch.ts`;
 * a refused retag also has its copy taken away. A refused save is remembered as seen, with what the
 * memory holds of it taken away, and is read again once it changes. `off` stops reading for an hour
 * while retags and removals go on.
 *
 * **Failures.** A refusal of one item, or a failure of the crawler's own, backs it off and, after 8
 * in a row, gives a document up for 28 days and a place for 12 hours. An outage, a timeout or a
 * connection to authorize again only backs it off, for at most 6 hours. One item the memory fails
 * is put off by itself; 3 in a row with no answer from the memory between them stop the source's
 * run, and the item that showed it is put off too. A place that showed it hands what it had not
 * retagged to its documents' own claims. A rate limit stops the run where accounts share the
 * allowance; otherwise that account is passed over until its limit lifts, and the run goes on.
 */
import { createLogger } from '@sim/logger'
import { mapSettledWithConcurrency } from '@sim/utils/concurrency'
import { describeError } from '@sim/utils/errors'
import { randomInt } from '@sim/utils/random'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { isSourcesEnabled, mayCrawlPersonalAccounts } from '@/lib/mothership/sources/availability'
import {
  type Batch,
  DocumentsOffError,
  failureOf,
  HOUR_MS,
  isOutage,
  isStop,
  MemoryFailedError,
  MINUTE_MS,
  postpone,
  SourcePausedError,
} from '@/lib/mothership/sources/batch'
import {
  passOnAccess,
  passOnAccessAlone,
  refreshDocument,
  takeOutUnsettledCopies,
  waitForDocuments,
} from '@/lib/mothership/sources/document-refresh'
import {
  claimDueItems,
  finishItems,
  listDueSources,
  loadObservers,
  postponeSource,
  type SourceItemRow,
  type SourceScope,
} from '@/lib/mothership/sources/items'
import { refreshPlace, startOver } from '@/lib/mothership/sources/place-refresh'
import { sourceProvider } from '@/lib/mothership/sources/providers'
import { sharesAllowance, SourceCallError } from '@/lib/mothership/sources/types'

const logger = createLogger('AssistantItemRefresh')

const CLAIM_SIZE = 40
/**
 * Failures in a row of a place's listing taken up from a saved page before it starts over, where
 * the provider gave no status that says the page itself was refused.
 */
const START_OVER_AFTER = 3
const SOURCES_AT_ONCE = 4
/** The most sources one run looks among for what is due. */
const MAX_SOURCES_A_RUN = 1000

/**
 * Works through the items that are due until none is or the time is up. Sources are worked on side
 * by side, from a different one each time, so that none waits for another's queue.
 */
export async function refreshDueItems(stopAt: number, signal?: AbortSignal): Promise<number> {
  const due = await listDueSources(MAX_SOURCES_A_RUN)
  const from = due.length ? randomInt(0, due.length) : 0
  const sources = [...due.slice(from), ...due.slice(0, from)]
  const results = await mapSettledWithConcurrency(sources, SOURCES_AT_ONCE, (scope) =>
    refreshSourceItems(scope, stopAt, signal)
  )
  signal?.throwIfAborted()
  let refreshed = 0
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') refreshed += result.value
    else
      logger.error('Source items could not be refreshed', {
        ...sources[index],
        error: describeError(result.reason),
      })
  }
  return refreshed
}

async function refreshSourceItems(
  scope: SourceScope,
  stopAt: number,
  signal?: AbortSignal
): Promise<number> {
  const provider = sourceProvider(scope.provider)
  const { organizationId } = scope
  if (
    !provider ||
    !(await isSourcesEnabled(organizationId)) ||
    !(await mayCrawlPersonalAccounts(organizationId))
  ) {
    await postponeSource(scope, new Date(Date.now() + HOUR_MS))
    return 0
  }
  return withResourceOutboundScope({ organizationId }, async () => {
    let refreshed = 0
    const run: Batch['run'] = { isDocumentsOff: false, limitedUntil: new Map(), memoryFailures: 0 }
    while (Date.now() < stopAt) {
      signal?.throwIfAborted()
      const rows = await claimDueItems(scope, CLAIM_SIZE)
      if (!rows.length) break
      const left = new Set(rows)
      try {
        const batch: Batch = {
          run,
          provider,
          observers: await loadObservers(provider, rows),
          observedAt: new Date().toISOString(),
          sessions: new Map(),
          stopAt,
          signal,
        }
        await refreshBatch(batch, rows, left)
      } catch (error) {
        if (!(error instanceof SourcePausedError)) throw error
        if (error instanceof MemoryFailedError)
          logger.warn('The memory failed several items in a row, so the source waits', scope)
        break
      } finally {
        refreshed += rows.length - left.size
        const { waitUntil } = run
        await finishItems([...left], (row) =>
          waitUntil && (!row.refreshAt || row.refreshAt < waitUntil) ? waitUntil : row.refreshAt
        )
      }
    }
    return refreshed
  })
}

async function refreshBatch(
  batch: Batch,
  rows: SourceItemRow[],
  left: Set<SourceItemRow>
): Promise<void> {
  const documents = rows.filter((row) => row.isDocument)
  const unread = new Set(await passOnAccess(batch, documents))
  for (const row of documents) if (!unread.has(row)) left.delete(row)
  for (const row of left) {
    if (Date.now() > batch.stopAt) return
    batch.signal?.throwIfAborted()
    if (row.isDocument && batch.run.isDocumentsOff) {
      await waitForDocuments(batch, row)
      left.delete(row)
      continue
    }
    try {
      if (row.isDocument) await refreshDocument(batch, row)
      else await refreshPlace(batch, row)
    } catch (error) {
      if (error instanceof DocumentsOffError && row.isDocument) {
        batch.run.isDocumentsOff = true
        await waitForDocuments(batch, row)
        left.delete(row)
        continue
      }
      if (isStop(batch, error)) {
        /** The one that showed the memory is down is put off, so it does not lead the next claim. */
        if (isOutage(batch, error)) {
          await postpone(row, failureOf(error), {})
          left.delete(row)
        }
        throw error
      }
      const refusal = error instanceof SourceCallError ? error : undefined
      if (refusal?.kind === 'rate_limited') {
        const until = new Date(Date.now() + (refusal.retryAfterMs ?? MINUTE_MS))
        const isShared = sharesAllowance(batch.provider)
        if (isShared) batch.run.waitUntil = until
        try {
          await takeOutUnsettledCopies(batch, isShared ? [...left] : [row])
        } finally {
          await finishItems([row], until)
          left.delete(row)
        }
        if (isShared) throw new SourcePausedError()
        continue
      }
      const failure = failureOf(error)
      if (failure.kind === 'failed')
        logger.error('An item failed', {
          itemId: row.id,
          error: describeError(error),
        })
      /**
       * Who can open a document is passed on even so, unless the memory is what failed; should that
       * show the memory is down, the item is still put off before the batch stops.
       */
      let stopped: unknown
      const changes = !row.isDocument
        ? refusal && (refusal.isRefusal || row.attempts + 1 >= START_OVER_AFTER)
          ? startOver(row)
          : {}
        : error instanceof MemoryFailedError
          ? {}
          : await passOnAccessAlone(batch, row).catch((passing: unknown) => {
              if (isStop(batch, passing)) stopped = passing
              return {}
            })
      await postpone(row, failure, changes)
      left.delete(row)
      if (stopped !== undefined) throw stopped
      continue
    }
    left.delete(row)
  }
}
