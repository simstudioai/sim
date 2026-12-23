import { db } from '@sim/db'
import { assistantSourceAccount, assistantSourceItem } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { mapSettledWithConcurrency } from '@sim/utils/concurrency'
import { describeError } from '@sim/utils/errors'
import { randomInt } from '@sim/utils/random'
import { backoffWithJitter } from '@sim/utils/retry'
import { compareStrings, sanitizeForJsonb, truncateAtCodePoint } from '@sim/utils/string'
import { and, asc, eq, gt, inArray, isNull, lt, ne, or, type SQL, sql } from 'drizzle-orm'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { sortAccessTokens } from '@/lib/knowledge/access/tokens'
import type { SourceItem } from '@/lib/mothership/generated/memory-sources'
import { isSourcesEnabled, mayCrawlPersonalAccounts } from '@/lib/mothership/sources/availability'
import { partsOf, withoutSecrets } from '@/lib/mothership/sources/content'
import {
  deliverSourceItems,
  inRequests,
  MAX_DELIVERY_ITEMS,
  SourceDeliveryError,
  type SourceOutcome,
} from '@/lib/mothership/sources/delivery'
import {
  claimDueItems,
  documentsIn,
  dropObservations,
  finishItems,
  type ItemChanges,
  listDueSources,
  loadObservers,
  makeDocumentsDue,
  makeItemDue,
  makeUnsaved,
  MAX_ACCESS_TOKENS,
  postponeSource,
  recordChanges,
  recordNodes,
  requestHeldDocuments,
  requestItems,
  saveProgress,
  type SourceItemRow,
  type SourceObserver,
  type SourceScope,
  UNDELIVERED,
} from '@/lib/mothership/sources/items'
import { sourceProvider } from '@/lib/mothership/sources/providers'
import { openSourceSession } from '@/lib/mothership/sources/session'
import {
  inheritsAccess,
  keepsDocuments,
  sharesAllowance,
  SourceCallError,
  type SourceDocument,
  type SourceProvider,
  type SourceSession,
} from '@/lib/mothership/sources/types'

const logger = createLogger('AssistantItemRefresh')

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
/** How soon what the memory refused to take back is tried again; its copy stays meanwhile. */
const REFUSED_RETRY_MS = HOUR_MS
const DAY_MS = 24 * HOUR_MS
const CLAIM_SIZE = 40
const SOURCES_AT_ONCE = 4
/** The most sources one run looks among for what is due. */
const MAX_SOURCES_A_RUN = 1000
const URL_LENGTH = 2000
const TITLE_LENGTH = 1000
/** A document is open until it has been left alone this long. */
const SETTLE_MS = DAY_MS
/** How far back a place's documents go when it is first listed. */
const HISTORY_MS = 90 * DAY_MS
/** Listings overlap by this much, so a change made while one ran is in the next. */
const OVERLAP_MS = 10 * MINUTE_MS
/** A busy place is listed every hour and a quiet one less and less often, down to twice a day. */
const MIN_DISCOVERY_MS = HOUR_MS
const MAX_DISCOVERY_MS = 12 * HOUR_MS
/** Refusals of an item in a row before it is given up on. */
const MAX_ATTEMPTS = 8
/** When a document that was refused that often is tried again, unless it changes before. */
const GIVEN_UP_MS = 28 * DAY_MS
/** The longest an item that keeps failing waits between tries. */
const MAX_BACKOFF_MS = 6 * HOUR_MS
/** How many people have to be told that a document is gone before it is taken to be deleted. */
const MAX_WITNESSES = 3
/** The most connections asked for one item in one batch. */
const MAX_BORROWS = 10
const DOCUMENTS_AT_ONCE = 5_000
/** How long reading waits once the memory says it takes no documents. */
const DOCUMENTS_OFF_MS = HOUR_MS

/** The accounts that open a document, as the assistant's memory is told them. */
const accessOf = (observers: readonly SourceObserver[]) =>
  sortAccessTokens(observers.map((observer) => observer.accountToken)).slice(0, MAX_ACCESS_TOKENS)

/** Tells whether the memory was last given this access, and not an equal one since taken back. */
const accessHash = (observers: readonly SourceObserver[]) =>
  sha256Hex(
    observers
      .map(({ accountToken, epoch }) => `${accountToken} ${epoch}`)
      .sort(compareStrings)
      .join('\n')
  )

/** Nothing more can be done for a source, or for its whole organization, for now. */
export class SourcePausedError extends Error {
  constructor(message = 'The source is paused') {
    super(message)
    this.name = 'SourcePausedError'
  }
}

/**
 * The memory takes no documents for the organization now. It still takes who can open what it
 * holds, and that a document is gone, so only reading waits.
 */
class DocumentsOffError extends SourcePausedError {
  constructor() {
    super('Documents are off for the organization')
    this.name = 'DocumentsOffError'
  }
}

/**
 * The memory failed a request, by an outage, a timeout or a lost answer, rather than refusing what it
 * held. One failing alone is taken for its item's trouble, and that item is put off; several in a
 * row are an outage, which stops the run.
 */
class MemoryFailedError extends SourcePausedError {
  constructor() {
    super('The memory failed a request')
    this.name = 'MemoryFailedError'
  }
}

/** Items in a row the memory fails before that is taken for an outage. */
const MAX_MEMORY_FAILURES = 3

/** What one worker knows while it works on a few of one source's items. */
interface Batch {
  provider: SourceProvider
  /**
   * Whether the memory has said it takes no documents, for the rest of this run; until when the
   * provider asked the source to wait, which holds for everything the run did not reach; until when
   * each account over its own limit is passed over; and how many items in a row the memory failed.
   */
  run: {
    isDocumentsOff: boolean
    waitUntil?: Date
    limitedUntil: Map<string, number>
    memoryFailures: number
  }
  observers: Map<string, SourceObserver[]>
  /**
   * When the observers were loaded, which is what everything the batch delivers says it observed,
   * so the memory leaves out an account forgotten since even when its document is read later.
   */
  observedAt: string
  /** Connections opened so far, so that each is opened once. */
  sessions: Map<string, SourceSession>
  stopAt: number
  signal?: AbortSignal
}

/**
 * Works through the items that are due until none is or the time is up: passes on who can see them,
 * and reads the changed ones once each, with a connection that can. Sources are worked on side by
 * side, from a different one each time, so that none waits for another's queue.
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
        const observedAt = new Date().toISOString()
        const batch: Batch = {
          run,
          provider,
          observers: await loadObservers(provider, rows),
          observedAt,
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
        /** Whatever was not reached stays due, and the next claim need not wait for the lease. */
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
    /**
     * Reading waits while documents are off, and the rest goes on, so none of it is held up. What
     * the memory already has stays right meanwhile: who may open it is passed on, and an old copy
     * of a document that changed since goes, since a new reader would be shown what it no longer
     * says.
     */
    const waitForDocuments = async () => {
      let changes: ItemChanges = {}
      try {
        changes = await (row.deliveredParts && row.deliveredVersion !== row.version
          ? takeOutOldCopy(row, batch.signal)
          : passOnAccessAlone(batch, row))
        batch.run.memoryFailures = 0
      } catch (passing) {
        if (isStop(batch, passing)) throw passing
      }
      await finishItems([row], new Date(Date.now() + DOCUMENTS_OFF_MS), changes)
      left.delete(row)
    }
    if (row.isDocument && batch.run.isDocumentsOff) {
      await waitForDocuments()
      continue
    }
    try {
      if (row.isDocument) await refreshDocument(batch, row)
      else await refreshPlace(batch, row)
      batch.run.memoryFailures = 0
    } catch (error) {
      if (error instanceof DocumentsOffError && row.isDocument) {
        batch.run.isDocumentsOff = true
        await waitForDocuments()
        continue
      }
      if (isStop(batch, error)) throw error
      const refusal = error instanceof SourceCallError ? error : undefined
      if (refusal?.kind === 'rate_limited') {
        const until = new Date(Date.now() + (refusal.retryAfterMs ?? MINUTE_MS))
        /**
         * Where everyone draws on one allowance, the wait holds for the rest of the run too. Where
         * each account has its own, only this item waits, and the run goes on with other accounts.
         */
        const isShared = sharesAllowance(batch.provider)
        if (isShared) batch.run.waitUntil = until
        await takeOutUnsettledCopies(batch, isShared ? [...left] : [row])
        await finishItems([row], until)
        left.delete(row)
        if (isShared) throw new SourcePausedError()
        continue
      }
      /**
       * One item that cannot be read, or cannot be taken as it is, must not hold up the rest, nor
       * lead every later claim and fail it again. Who can open a document is passed on even so.
       */
      const failure = failureOf(error)
      if (failure.kind === 'failed')
        logger.error('An item failed', {
          itemId: row.id,
          error: describeError(error),
        })
      /** Where the memory failed it, passing access on again would only fail with it. */
      const changes = !row.isDocument
        ? refusal
          ? startOver(row)
          : {}
        : error instanceof MemoryFailedError
          ? {}
          : await passOnAccessAlone(batch, row).catch((passing: unknown) => {
              if (isStop(batch, passing)) throw passing
              return {}
            })
      await postpone(row, failure, changes)
    }
    left.delete(row)
  }
}

const observersOf = (batch: Batch, row: SourceItemRow) => batch.observers.get(row.id) ?? []

/**
 * A place whose provider failed its listing where it was taken up again lists from the start next
 * time: the provider may no longer take the page it saved, which can expire or be tied to its query.
 */
function startOver(row: SourceItemRow): ItemChanges {
  if (!row.progress?.run) return {}
  const { run, ...progress } = row.progress
  return { progress }
}

/** Removes the memory's copy of a document that changed since, to be saved anew. */
async function takeOutOldCopy(row: SourceItemRow, signal?: AbortSignal): Promise<ItemChanges> {
  const outcomes = await deliver(
    row.organizationId,
    [removalOf(row, new Date().toISOString())],
    signal
  )
  /** Not taken out, it is still the memory's, and is tried again when reading next waits. */
  return isTakenBack(outcomes.get(row.id)) ? UNDELIVERED : {}
}

/** Whether a removal took the copy away, or found none to take. */
const isTakenBack = (outcome: SourceOutcome | undefined) =>
  outcome === 'applied' || outcome === 'unchanged'

/**
 * Parts the memory would not take away when it refused a save: still its own, under access it was
 * never told of, so they go rather than being passed on to anyone.
 */
const hasLeftParts = (row: SourceItemRow) =>
  row.deliveredParts > 0 && row.deliveredAccess === null && row.deliveredVersion !== null

/** Takes away what a refused save left, its version kept so it is read again only once it changes. */
async function takeOutLeftParts(
  row: SourceItemRow,
  observedAt: string,
  signal?: AbortSignal
): Promise<ItemChanges | undefined> {
  const outcomes = await deliver(row.organizationId, [removalOf(row, observedAt)], signal)
  return isTakenBack(outcomes.get(row.id)) ? { deliveredParts: 0, attempts: 0 } : undefined
}

/** Gives a document that could not be read again who can open it now, if that changed. */
async function passOnAccessAlone(batch: Batch, row: SourceItemRow): Promise<ItemChanges> {
  if (hasLeftParts(row)) return (await takeOutLeftParts(row, batch.observedAt, batch.signal)) ?? {}
  const observers = observersOf(batch, row)
  if (!row.deliveredParts || !observers.length || row.deliveredAccess === accessHash(observers))
    return {}
  const outcome = (
    await retag(row.organizationId, [row], observers, batch.observedAt, batch.signal)
  ).get(row.id)
  if (outcome === 'missing') return UNDELIVERED
  /** Something newer was there, so this access is not what the memory holds, and goes again. */
  return outcome === 'stale' ? {} : { deliveredAccess: accessHash(observers) }
}

async function deliver(
  organizationId: string,
  items: SourceItem[],
  signal?: AbortSignal
): Promise<Map<string, SourceOutcome>> {
  const outcomes = new Map<string, SourceOutcome>()
  /** In as many requests as their encoded size takes. */
  for (const request of inRequests(items)) {
    /**
     * Only a refusal of what was sent is the items' own; anything else, an outage, a timeout or a
     * missing endpoint, is the whole service's, and costs the items none of their attempts.
     */
    const answered = await deliverSourceItems(organizationId, request, signal).catch(
      (error: unknown) => {
        if (isRefusalOfItems(error)) throw error
        /** A refusal of the caller, or a service that does not take this, stops everything. */
        if (error instanceof SourceDeliveryError && (error.status < 500 || error.isUnavailable)) {
          if (!error.isUnavailable)
            logger.error('The memory refused a delivery whatever it held', {
              status: error.status,
            })
          throw new SourcePausedError()
        }
        throw new MemoryFailedError()
      }
    )
    if ([...answered.values()].includes('off')) throw new DocumentsOffError()
    for (const [itemId, outcome] of answered) outcomes.set(itemId, outcome)
  }
  return outcomes
}

/** Refusals of the caller or its pace, which say nothing of the items sent. */
const CALLER_REFUSED_STATUSES: readonly number[] = [401, 403, 429]

const isRefusalOfItems = (error: unknown) =>
  error instanceof SourceDeliveryError &&
  !error.isUnavailable &&
  error.status >= 400 &&
  error.status < 500 &&
  !CALLER_REFUSED_STATUSES.includes(error.status)

const addressOf = ({ provider, tenant, externalId }: SourceItemRow) => ({
  provider,
  tenant,
  externalId,
})

/** Takes a whole document out of the memory. */
const removalOf = (row: SourceItemRow, observedAt: string): SourceItem => ({
  itemId: row.id,
  action: 'remove',
  ...addressOf(row),
  observedAt,
})

/** When a delivered document is read again though nothing says it changed. */
const rereadOf = (row: SourceItemRow) =>
  row.progress?.rereadAt ? new Date(row.progress.rereadAt) : null

const GONE = {
  ...UNDELIVERED,
  status: 'gone',
  progress: null,
  attempts: 0,
} as const

/**
 * Settles the documents that need no reading: those nobody can see any more are removed, and those
 * whose access alone changed get the new one. Returns the documents still to be read.
 */
async function passOnAccess(batch: Batch, documents: SourceItemRow[]): Promise<SourceItemRow[]> {
  /** A source that keeps only places has none of its documents kept, whatever is on record. */
  if (!keepsDocuments(batch.provider)) {
    await dropDocuments(documents)
    return []
  }
  const now = Date.now()
  const lost: SourceItemRow[] = []
  const retagged: SourceItemRow[] = []
  const leftOver: SourceItemRow[] = []
  const settled: SourceItemRow[] = []
  const unread: SourceItemRow[] = []
  for (const row of documents) {
    const observers = observersOf(batch, row)
    const rereadAt = rereadOf(row)
    if (!observers.length || row.status === 'gone') lost.push(row)
    else if (row.deliveredVersion !== row.version || (rereadAt && rereadAt.getTime() <= now))
      unread.push(row)
    else if (hasLeftParts(row)) leftOver.push(row)
    else if (row.deliveredParts && row.deliveredAccess !== accessHash(observers)) retagged.push(row)
    else settled.push(row)
  }
  await finishItems(settled, rereadOf, { attempts: 0 })
  await together(batch, lost, (rows) => removeDocuments(rows, batch.observedAt, batch.signal))
  for (const row of leftOver)
    await alone(batch, row, async () => {
      const changes = await takeOutLeftParts(row, batch.observedAt, batch.signal)
      await finishItems(
        [row],
        changes ? rereadOf(row) : new Date(Date.now() + REFUSED_RETRY_MS),
        changes
      )
    })
  for (const row of retagged)
    await alone(batch, row, async () => {
      const observers = observersOf(batch, row)
      const outcome = (
        await retag(row.organizationId, [row], observers, batch.observedAt, batch.signal)
      ).get(row.id)
      if (outcome === 'stale') return finishItems([row], new Date(Date.now() + MINUTE_MS))
      const isMissing = outcome === 'missing'
      await finishItems(
        [row],
        isMissing ? new Date() : rereadOf(row),
        isMissing ? UNDELIVERED : { deliveredAccess: accessHash(observers), attempts: 0 }
      )
    })
  return unread
}

/**
 * Takes out the copies of unread documents whose readers changed, as reading them has to wait:
 * someone who lost one must not keep it, nor someone new be shown what it may no longer say.
 */
async function takeOutUnsettledCopies(batch: Batch, rows: SourceItemRow[]): Promise<void> {
  const unsettled = rows.filter(
    (row) =>
      row.isDocument &&
      row.deliveredParts > 0 &&
      row.deliveredAccess !== accessHash(observersOf(batch, row))
  )
  if (!unsettled.length) return
  const observedAt = new Date().toISOString()
  const outcomes = await deliver(
    unsettled[0].organizationId,
    unsettled.map((row) => removalOf(row, observedAt)),
    batch.signal
  ).catch((error: unknown) => {
    if (isStop(batch, error)) throw error
    logger.warn('Copies whose readers changed were not taken out', { error: describeError(error) })
    return new Map<string, SourceOutcome>()
  })
  for (const row of unsettled)
    if (isTakenBack(outcomes.get(row.id))) await recordChanges(row, UNDELIVERED)
}

/**
 * Whether a failure ends the whole batch rather than one item of it. A request the memory failed is
 * counted, and ends the batch only once several items in a row have failed.
 */
function isStop(batch: Batch, error: unknown): boolean {
  if (batch.signal?.aborted) return true
  if (error instanceof MemoryFailedError) return ++batch.run.memoryFailures >= MAX_MEMORY_FAILURES
  return error instanceof SourcePausedError
}

/** What becomes of an item that could not be settled by itself. */
type PutOff = (row: SourceItemRow, error: unknown) => Promise<void> | void

/** A claimed item is put off, a little longer each time. */
const putOffClaimed: PutOff = async (row, error) => {
  if (!(error instanceof MemoryFailedError))
    logger.error('An item could not be settled', {
      itemId: row.id,
      error: describeError(error),
    })
  await postpone(row, failureOf(error), {})
}

/** Settles one item, putting it off when that fails for reasons of its own. */
async function alone(
  batch: Batch,
  row: SourceItemRow,
  work: () => Promise<void>,
  putOff: PutOff = putOffClaimed
): Promise<void> {
  try {
    await work()
    batch.run.memoryFailures = 0
  } catch (error) {
    if (isStop(batch, error)) throw error
    await putOff(row, error)
  }
}

/**
 * Settles items in one request, then one at a time if that fails, so that one the memory cannot take
 * holds up none of the rest. The failed request is not counted: whose trouble it was is not known.
 */
async function together(
  batch: Batch,
  rows: SourceItemRow[],
  work: (rows: SourceItemRow[]) => Promise<void>,
  putOff: PutOff = putOffClaimed
): Promise<void> {
  if (rows.length > 1) {
    try {
      await work(rows)
      batch.run.memoryFailures = 0
      return
    } catch (error) {
      if (!(error instanceof MemoryFailedError) && isStop(batch, error)) throw error
      batch.signal?.throwIfAborted()
    }
  }
  for (const row of rows) await alone(batch, row, () => work([row]), putOff)
}

/**
 * Gives documents new access. One the memory will not retag must not keep its wider access, so it
 * goes and answers as missing, to be saved again.
 */
async function retag(
  organizationId: string,
  rows: SourceItemRow[],
  observers: readonly SourceObserver[],
  observedAt: string,
  signal?: AbortSignal
): Promise<Map<string, SourceOutcome>> {
  const access = accessOf(observers)
  const outcomes = await deliver(
    organizationId,
    rows.map((row) => ({
      itemId: row.id,
      action: 'retag',
      ...addressOf(row),
      access,
      observedAt,
    })),
    signal
  )
  const refused = rows.filter((row) => outcomes.get(row.id) === 'refused')
  if (refused.length) {
    await deliver(
      organizationId,
      refused.map((row) => removalOf(row, observedAt)),
      signal
    )
    /**
     * Saved anew, it goes with the access it has now, whether or not the old copy went. A save the
     * memory refuses too keeps its parts on record, and their removal is tried again.
     */
    for (const row of refused) outcomes.set(row.id, 'missing')
  }
  return outcomes
}

/**
 * Lets go of what is on record of a source's documents once it keeps only places. The memory is
 * told nothing: it takes no document of such a source, and lets go of any it holds itself.
 */
function dropDocuments(rows: SourceItemRow[]): Promise<void> {
  return finishItems(rows, null, GONE)
}

async function removeDocuments(
  rows: SourceItemRow[],
  observedAt: string,
  signal?: AbortSignal
): Promise<void> {
  const delivered = rows.filter((row) => row.deliveredParts)
  const outcomes = delivered.length
    ? await deliver(
        delivered[0].organizationId,
        delivered.map((row) => removalOf(row, observedAt)),
        signal
      )
    : new Map<string, SourceOutcome>()
  /**
   * One the memory holds something newer of took no removal, and one it refused to take away is
   * still readable there: both keep what was delivered, and are looked at again.
   */
  const stale = rows.filter((row) => outcomes.get(row.id) === 'stale')
  const refused = rows.filter((row) => outcomes.get(row.id) === 'refused')
  await finishItems(
    rows.filter((row) => !stale.includes(row) && !refused.includes(row)),
    null,
    GONE
  )
  await finishItems(stale, new Date(Date.now() + MINUTE_MS))
  await finishItems(refused, new Date(Date.now() + REFUSED_RETRY_MS))
}

/**
 * Borrows the connections that can see an item, the least recently used first, until one answers, so
 * that the work and each person's allowance are shared among everyone who has it. One that turns out
 * not to see it loses that observation. A document in a place has none of its own, so a few people
 * who can all see the place settle whether it is gone. Null when nobody sees the item.
 */
async function borrow<T>(
  batch: Batch,
  row: SourceItemRow,
  attempt: (session: SourceSession) => Promise<T>
): Promise<{ answer: T } | null> {
  const inherits = row.isDocument && inheritsAccess(batch.provider)
  const observers = observersOf(batch, row)
  let failure: SourceCallError | undefined
  let witnesses = 0
  let tried = 0
  for (const observer of observers) {
    if (tried === MAX_BORROWS || witnesses === MAX_WITNESSES || Date.now() > batch.stopAt) break
    /** An account over its own limit is not asked again in this run. */
    const limitedFor = (batch.run.limitedUntil.get(observer.id) ?? 0) - Date.now()
    if (limitedFor > 0) {
      failure = new SourceCallError('rate_limited', 'Over its limit earlier in this run', {
        retryAfterMs: limitedFor,
      })
      continue
    }
    tried++
    try {
      return { answer: await attempt(await openOnce(batch, observer)) }
    } catch (error) {
      if (!(error instanceof SourceCallError)) throw error
      if (error.kind === 'rate_limited') {
        /** Where everyone spends one allowance, the next to be asked would be told the same. */
        if (sharesAllowance(batch.provider)) throw error
        batch.run.limitedUntil.set(observer.id, Date.now() + (error.retryAfterMs ?? MINUTE_MS))
        failure = error
      } else if (error.kind !== 'gone') failure ??= error
      else if (inherits) witnesses++
      else {
        await dropObservations(db, observer.id, { itemId: row.id })
        /** What is saved next must not name it among those who can open the item. */
        batch.observers.set(
          row.id,
          observersOf(batch, row).filter(({ id }) => id !== observer.id)
        )
      }
    }
  }
  if (failure) throw failure
  const isGone = inherits
    ? witnesses === MAX_WITNESSES || witnesses === observers.length
    : tried === observers.length
  if (!isGone) throw new SourceCallError('failed', 'Not everyone who can see it was asked in time')
  return null
}

async function openOnce(batch: Batch, observer: SourceObserver): Promise<SourceSession> {
  const open = batch.sessions.get(observer.id)
  if (open) return open
  await db
    .update(assistantSourceAccount)
    .set({ lastUsedAt: new Date() })
    .where(eq(assistantSourceAccount.id, observer.id))
  const session = await openSourceSession(batch.provider, observer, batch.signal)
  batch.sessions.set(observer.id, session)
  return session
}

/** Why an item could not be read or taken, and whether that was a refusal of the item itself. */
interface ItemFailure {
  kind: string
  isOwn: boolean
}

/**
 * Only a refusal of the item, by the provider or the memory, or a failure of the crawler's own,
 * counts towards giving up on it. An outage, a timeout or a connection to authorize again says
 * nothing of the item, so it is waited out however long it lasts.
 */
function failureOf(error: unknown): ItemFailure {
  if (error instanceof MemoryFailedError) return { kind: 'unavailable', isOwn: false }
  if (error instanceof SourceCallError) return { kind: error.kind, isOwn: error.isRefusal }
  if (error instanceof SourceDeliveryError) return { kind: 'rejected', isOwn: true }
  return { kind: 'failed', isOwn: true }
}

/** Puts an item off after it could not be read or taken, a little longer each time. */
async function postpone(
  row: SourceItemRow,
  { kind, isOwn }: ItemFailure,
  changes: ItemChanges
): Promise<void> {
  const attempts = row.attempts + 1
  const givenUp = isOwn && attempts >= MAX_ATTEMPTS
  logger.warn('An item could not be refreshed', {
    itemId: row.id,
    provider: row.provider,
    kind,
    attempts,
    givenUp,
  })
  const wait = givenUp
    ? row.isDocument
      ? GIVEN_UP_MS
      : MAX_DISCOVERY_MS
    : backoffWithJitter(attempts, null, { baseMs: MINUTE_MS, maxMs: MAX_BACKOFF_MS })
  await finishItems([row], new Date(Date.now() + wait), {
    ...changes,
    attempts: givenUp ? 0 : attempts,
  })
}

async function refreshDocument(batch: Batch, row: SourceItemRow): Promise<void> {
  const { provider, observedAt, signal } = batch
  if (!keepsDocuments(provider)) return dropDocuments([row])
  const read = await borrow(batch, row, (session) => provider.read(session, row))
  if (!read) return removeDocuments([row], observedAt, signal)
  const { answer } = read
  /** A document that moved is under its new id from now on. */
  if (answer && answer.node.externalId !== row.externalId) {
    await recordNodes(db, { organizationId: row.organizationId, provider }, [answer.node])
    return removeDocuments([row], observedAt, signal)
  }
  /** One that moved to another place takes that place's access, which is loaded when it is next due. */
  const parent = answer?.node.parent
  if (
    inheritsAccess(provider) &&
    parent &&
    (parent.type !== row.parentType || parent.externalId !== row.parentExternalId)
  ) {
    await recordNodes(db, { organizationId: row.organizationId, provider }, [answer.node])
    return finishItems([row], new Date())
  }
  const observers = observersOf(batch, row)
  const saved = answer && (await saveDocument(provider, row, answer, observers, observedAt, signal))
  if (!saved) {
    /** What may not be kept is remembered as seen, so it is not read again until it changes. */
    const outcomes = row.deliveredParts
      ? await deliver(row.organizationId, [removalOf(row, observedAt)], signal)
      : undefined
    if (outcomes?.get(row.id) === 'stale')
      return finishItems([row], new Date(Date.now() + MINUTE_MS))
    if (outcomes?.get(row.id) === 'refused')
      return finishItems([row], new Date(Date.now() + REFUSED_RETRY_MS))
    return finishItems([row], null, {
      ...GONE,
      status: 'active',
      deliveredVersion: row.version,
    })
  }
  /** Something newer was already there, so this read is not what the memory holds: read it again. */
  if (saved.outcomes.includes('stale')) return finishItems([row], new Date(Date.now() + MINUTE_MS))
  await finishItems([row], saved.next, saved.changes)
  /** What the memory refused has no access there to bring up to date. */
  if (!inheritsAccess(provider) || saved.outcomes.includes('refused')) return
  /** Its place may have got another reader, or lost one, while this was on its way. */
  const current = (await loadObservers(provider, [row])).get(row.id) ?? []
  if (accessHash(current) !== saved.changes.deliveredAccess) await makeItemDue(row.id)
}

interface SavedDocument {
  next: Date | null
  changes: ItemChanges
  outcomes: SourceOutcome[]
}

const partId = (externalId: string, part: number) =>
  part === 1 ? { externalId } : { externalId: `${externalId}#${part}`, partOf: externalId }

/**
 * Saves a document, in as many parts as it takes. Null when it has no text to save, or comes from a
 * source that keeps only places.
 */
export async function saveDocument(
  provider: SourceProvider,
  row: SourceItemRow,
  { node, content, url, activeAt }: SourceDocument,
  observers: readonly SourceObserver[],
  observedAt: string,
  signal?: AbortSignal
): Promise<SavedDocument | null> {
  if (!keepsDocuments(provider)) return null
  const parts = partsOf(content)
  if (!parts.length) return null
  const access = accessOf(observers)
  const settlesAt = activeAt.getTime() + SETTLE_MS
  const open = settlesAt > Date.now()
  const title = withoutSecrets(sanitizeForJsonb(node.name)).trim() || node.externalId
  const { externalId, ...source } = addressOf(row)
  const items: SourceItem[] = parts.map((text, index) => ({
    itemId: `${row.id}:${index + 1}`,
    action: 'save',
    ...source,
    type: row.type,
    ...partId(externalId, index + 1),
    version: node.version,
    observedAt,
    ...(activeAt.getTime() > 0 && { modifiedAt: activeAt.toISOString() }),
    title: truncateAtCodePoint(
      parts.length > 1 ? `${title} (part ${index + 1})` : title,
      TITLE_LENGTH - 3
    ),
    content: text,
    ...(url && url.length <= URL_LENGTH && URL.canParse(url) && { sourceUrl: url }),
    ...(node.parent && { place: node.parent }),
    open,
    access,
  }))
  for (let part = parts.length + 1; part <= row.deliveredParts; part++)
    items.push({
      itemId: `${row.id}:${part}`,
      action: 'remove',
      ...source,
      ...partId(externalId, part),
      observedAt,
    })
  /**
   * The memory may hold what is sent before its answer is back, or when none comes: kept on record
   * first, so that the document's removal goes when it does, whatever became of this save.
   */
  const isRaised = parts.length > row.deliveredParts
  const keepParts = (deliveredParts: SQL | number) =>
    db.update(assistantSourceItem).set({ deliveredParts }).where(eq(assistantSourceItem.id, row.id))
  if (isRaised)
    await keepParts(sql`greatest(${assistantSourceItem.deliveredParts}, ${parts.length})`)
  const outcomes: SourceOutcome[] = []
  for (const [index, request] of inRequests(items).entries()) {
    const answered = await deliver(row.organizationId, request, signal).catch(
      async (error: unknown) => {
        /** Refused outright, the first request left nothing there to take away. */
        if (index === 0 && isRaised && isRefusalOfItems(error)) await keepParts(row.deliveredParts)
        throw error
      }
    )
    outcomes.push(...answered.values())
  }
  const { rereadMs } = provider
  const rereadAt = open
    ? new Date(settlesAt)
    : rereadMs
      ? new Date(Date.now() + randomInt(rereadMs / 2, rereadMs))
      : null
  /**
   * What the memory refused is not kept, any part of it, so it is not passed access later either:
   * it is remembered as seen, and read again once it changes.
   */
  const isRefused = outcomes.includes('refused')
  /** Parts the memory would not take away either are still its own, and go again later. */
  let isLeft = false
  if (isRefused) {
    const removedAt = new Date().toISOString()
    const removed = await deliver(
      row.organizationId,
      Array.from({ length: Math.max(parts.length, row.deliveredParts) }, (_, index) => ({
        itemId: `${row.id}:${index + 1}`,
        action: 'remove' as const,
        ...source,
        ...partId(externalId, index + 1),
        observedAt: removedAt,
      })),
      signal
    )
    isLeft = [...removed.values()].some((outcome) => !isTakenBack(outcome))
  }
  return {
    outcomes,
    next: isLeft ? new Date(Date.now() + REFUSED_RETRY_MS) : rereadAt,
    /**
     * Left on record, the parts are taken away when it is next due, without reading it again: its
     * version stays, and its access, unknown to the memory, is what sends them to be removed.
     */
    changes: {
      status: 'active',
      deliveredVersion: row.version,
      deliveredAccess: isRefused ? null : accessHash(observers),
      deliveredParts: isRefused
        ? isLeft
          ? Math.max(parts.length, row.deliveredParts)
          : 0
        : parts.length,
      progress: rereadAt && { rereadAt: rereadAt.toISOString() },
      attempts: 0,
    },
  }
}

/** Passes a place's access on to its documents, then lists those that changed when it is time. */
async function refreshPlace(batch: Batch, row: SourceItemRow): Promise<void> {
  const { provider, stopAt } = batch
  const observers = observersOf(batch, row)
  if (!observers.length) {
    while (await makeDocumentsDue(row, DOCUMENTS_AT_ONCE))
      if (Date.now() > stopAt) return finishItems([row], new Date())
    return finishItems([row], null, GONE)
  }
  if (!inheritsAccess(provider)) return finishItems([row], null, { attempts: 0 })
  if (!(await retagPlace(batch, row, observers))) return finishItems([row], new Date())
  const passedOn = { deliveredAccess: accessHash(observers), attempts: 0 }
  const nextAt = row.progress?.nextAt ? new Date(row.progress.nextAt) : null
  if (nextAt && nextAt.getTime() > Date.now()) return finishItems([row], nextAt, passedOn)
  const listed = await borrow(batch, row, (session) => discoverDocuments(batch, session, row))
  /** Without an answer, nobody who was seen to have the place can still open it. */
  await finishItems(
    [row],
    listed ? listed.answer.next : new Date(),
    listed ? { ...passedOn, ...listed.answer.changes } : {}
  )
}

/**
 * Gives every document in a place the place's access. One that cannot be given it keeps what is on
 * record and is asked for, to be put off by itself, so it holds up neither the rest of the place nor
 * its listing. False when the time ran out first.
 */
async function retagPlace(
  batch: Batch,
  place: SourceItemRow,
  observers: readonly SourceObserver[]
): Promise<boolean> {
  const hash = accessHash(observers)
  if (place.deliveredAccess === hash) return true
  await requestHeldDocuments(place, hash)
  for (let after = ''; ;) {
    const stale = await db
      .select()
      .from(assistantSourceItem)
      .where(
        and(
          documentsIn(place),
          gt(assistantSourceItem.id, after),
          gt(assistantSourceItem.deliveredParts, 0),
          /** What a refused save left has no access to bring up to date: it is taken away instead. */
          sql`NOT (${assistantSourceItem.deliveredAccess} IS NULL
            AND ${assistantSourceItem.deliveredVersion} IS NOT NULL)`,
          sql`${assistantSourceItem.deliveredAccess} IS DISTINCT FROM ${hash}`,
          ne(assistantSourceItem.status, 'gone'),
          or(
            isNull(assistantSourceItem.leaseExpiresAt),
            lt(assistantSourceItem.leaseExpiresAt, new Date())
          )
        )
      )
      .orderBy(asc(assistantSourceItem.parentExternalId), asc(assistantSourceItem.id))
      .limit(MAX_DELIVERY_ITEMS)
    if (!stale.length) return true
    const outcomes = new Map<string, SourceOutcome>()
    const failed: string[] = []
    await together(
      batch,
      stale,
      async (rows) => {
        const answered = await retag(
          place.organizationId,
          rows,
          observers,
          batch.observedAt,
          batch.signal
        )
        for (const [id, outcome] of answered) outcomes.set(id, outcome)
      },
      (row, error) => {
        logger.warn('A document could not be given its place access', {
          itemId: row.id,
          error: describeError(error),
        })
        failed.push(row.id)
      }
    )
    const ids = stale.flatMap(({ id }) => (outcomes.has(id) ? [id] : []))
    const missing = ids.filter((id) => outcomes.get(id) === 'missing')
    /** One the memory holds something newer of keeps its old access on record, and goes again. */
    const isStale = (id: string) => outcomes.get(id) === 'stale'
    const taken = ids.filter((id) => !isStale(id))
    if (taken.length)
      await db
        .update(assistantSourceItem)
        .set({ deliveredAccess: hash })
        .where(inArray(assistantSourceItem.id, taken))
    await requestItems(ids.filter(isStale), new Date(Date.now() + MINUTE_MS))
    await requestItems(failed, new Date())
    await makeUnsaved(missing)
    after = stale[stale.length - 1].id
    if (Date.now() > batch.stopAt) return false
  }
}

async function discoverDocuments(
  { provider, stopAt }: Batch,
  session: SourceSession,
  row: SourceItemRow
): Promise<{ next: Date; changes: ItemChanges }> {
  const now = Date.now()
  const progress = row.progress ?? {}
  const startedAt = progress.run?.startedAt ?? new Date(now).toISOString()
  const since = listSince(progress.since, Date.parse(startedAt))
  let cursor = progress.run?.cursor
  let changedAt = progress.changedAt ?? startedAt
  while (provider.discover) {
    const page = await provider.discover(session, row, {
      since,
      startedAt: new Date(startedAt),
      cursor,
    })
    const { changed } = await recordNodes(
      db,
      { organizationId: row.organizationId, provider },
      page.nodes
    )
    if (changed) changedAt = new Date().toISOString()
    if (!page.cursor) break
    cursor = page.cursor
    const isMine = await saveProgress(row, {
      ...progress,
      run: { startedAt, cursor },
      changedAt,
    })
    if (!isMine || Date.now() > stopAt) return { next: new Date(), changes: {} }
  }
  const quietMs = now - Date.parse(changedAt)
  const next = new Date(now + Math.min(MAX_DISCOVERY_MS, Math.max(MIN_DISCOVERY_MS, quietMs / 10)))
  return {
    next,
    changes: {
      progress: { since: startedAt, changedAt, nextAt: next.toISOString() },
    },
  }
}

/** Where a place's next listing starts: its history first, then what changed since the last. */
function listSince(since: string | undefined, startedAt: number): Date {
  return new Date(since ? Date.parse(since) - OVERLAP_MS : startedAt - HISTORY_MS)
}
