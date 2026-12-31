import { db } from '@sim/db'
import { assistantSourceAccount } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { describeError } from '@sim/utils/errors'
import { backoffWithJitter } from '@sim/utils/retry'
import { compareStrings } from '@sim/utils/string'
import { eq } from 'drizzle-orm'
import { sortAccessTokens } from '@/lib/knowledge/access/tokens'
import type { SourceItem } from '@/lib/mothership/generated/memory-sources'
import {
  deliverSourceItems,
  inRequests,
  SourceDeliveryError,
  type SourceOutcome,
} from '@/lib/mothership/sources/delivery'
import {
  CLEARED,
  dropObservations,
  finishItems,
  type ItemChanges,
  MAX_ACCESS_TOKENS,
  type SourceItemRow,
  type SourceObserver,
  UNDELIVERED,
} from '@/lib/mothership/sources/items'
import { openSourceSession } from '@/lib/mothership/sources/session'
import {
  inheritsAccess,
  sharesAllowance,
  SourceCallError,
  type SourceProvider,
  type SourceSession,
} from '@/lib/mothership/sources/types'

const logger = createLogger('AssistantItemRefresh')

export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS
/** How soon what the memory refused to take back is tried again; its copy stays meanwhile. */
export const REFUSED_RETRY_MS = 60 * MINUTE_MS
/** The longest a place goes between listings, and a place given up on waits. */
export const MAX_DISCOVERY_MS = 12 * HOUR_MS
/** Refusals of an item in a row before it is given up on. */
const MAX_REFUSALS = 8
/** When a document that was refused that often is tried again, unless it changes before. */
const GIVEN_UP_MS = 28 * DAY_MS
/** The longest an item that keeps failing waits between tries. */
const MAX_BACKOFF_MS = 6 * HOUR_MS
/** How many people have to be told that a document is gone before it is taken to be deleted. */
const MAX_WITNESSES = 3
/** The most connections asked for one item in one batch. */
const MAX_BORROWS = 10
/** Items in a row the memory fails before that is taken for an outage. */
const MAX_MEMORY_FAILURES = 3

/** The accounts that open a document, as the assistant's memory is told them. */
export const accessOf = (observers: readonly SourceObserver[]) =>
  sortAccessTokens(observers.map((observer) => observer.accountToken)).slice(0, MAX_ACCESS_TOKENS)

/** Tells whether the memory was last given this access, and not an equal one since taken back. */
export const accessHash = (observers: readonly SourceObserver[]) =>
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

/** The memory takes no documents for the organization now: only reading waits. */
export class DocumentsOffError extends SourcePausedError {
  constructor() {
    super('Documents are off for the organization')
    this.name = 'DocumentsOffError'
  }
}

/** The memory failed a request, by an outage, a timeout or a lost answer, rather than refusing it. */
export class MemoryFailedError extends SourcePausedError {
  constructor(cause: unknown) {
    super('The memory failed a request')
    this.name = 'MemoryFailedError'
    this.cause = cause
  }
}

/** What one worker knows while it works on a few of one source's items. */
export interface Batch {
  provider: SourceProvider
  /** What holds for the whole run, across its batches. */
  run: {
    /** The memory said it takes no documents. */
    isDocumentsOff: boolean
    /** The provider asked every account sharing an allowance to wait until then. */
    waitUntil?: Date
    /** When each account over its own limit may be asked again. */
    limitedUntil: Map<string, number>
    /** Items in a row the memory failed. */
    memoryFailures: number
  }
  observers: Map<string, SourceObserver[]>
  /** When the observers were loaded, which everything the batch delivers says it observed. */
  observedAt: string
  /** Connections opened so far, so that each is opened once. */
  sessions: Map<string, SourceSession>
  stopAt: number
  signal?: AbortSignal
}

export const observersOf = (batch: Batch, row: SourceItemRow) => batch.observers.get(row.id) ?? []

/** What a delivery is made for: the run whose count of the memory's failures an answer clears. */
export interface DeliveryContext {
  signal?: AbortSignal
  run?: Batch['run']
}

/**
 * Sends items to the memory, in as many requests as their encoded size takes. Only a refusal of what
 * was sent is thrown as the items' own; a refusal of the caller or a service without the route
 * pauses everything, and anything else is a {@link MemoryFailedError}.
 */
export async function deliver(
  organizationId: string,
  items: SourceItem[],
  { signal, run }: DeliveryContext = {}
): Promise<Map<string, SourceOutcome>> {
  const outcomes = new Map<string, SourceOutcome>()
  for (const request of inRequests(items)) {
    const answered = await deliverSourceItems(organizationId, request, signal).catch(
      (error: unknown) => {
        if (isRefusalOfItems(error)) {
          /** It answered, if only to refuse what was sent. */
          if (run) run.memoryFailures = 0
          throw error
        }
        if (error instanceof SourceDeliveryError && (error.status < 500 || error.isUnavailable)) {
          if (!error.isUnavailable)
            logger.error('The memory refused a delivery whatever it held', {
              status: error.status,
            })
          throw new SourcePausedError()
        }
        throw new MemoryFailedError(error)
      }
    )
    /** The memory answered, so whatever failed before was not an outage. */
    if (run) run.memoryFailures = 0
    if ([...answered.values()].includes('off')) throw new DocumentsOffError()
    for (const [itemId, outcome] of answered) outcomes.set(itemId, outcome)
  }
  return outcomes
}

/** Refusals of the caller or its pace, which say nothing of the items sent. */
const CALLER_REFUSED_STATUSES: readonly number[] = [401, 403, 429]

export const isRefusalOfItems = (error: unknown) =>
  error instanceof SourceDeliveryError &&
  !error.isUnavailable &&
  error.status >= 400 &&
  error.status < 500 &&
  !CALLER_REFUSED_STATUSES.includes(error.status)

export const addressOf = ({ provider, tenant, externalId }: SourceItemRow) => ({
  provider,
  tenant,
  externalId,
})

/** Takes a whole document out of the memory. */
export const removalOf = (row: SourceItemRow, observedAt: string): SourceItem => ({
  itemId: row.id,
  action: 'remove',
  ...addressOf(row),
  observedAt,
})

/** Whether a removal took the copy away, or found none to take. */
export const isTakenBack = (outcome: SourceOutcome | undefined) =>
  outcome === 'applied' || outcome === 'unchanged'

/** When an item is next due, null for not until something asks, and what is recorded of it. */
export interface Settled {
  next: Date | null | ((row: SourceItemRow) => Date | null)
  changes: ItemChanges
}

const NEWER: Settled = { next: () => new Date(Date.now() + MINUTE_MS), changes: {} }
const REFUSED: Settled = { next: () => new Date(Date.now() + REFUSED_RETRY_MS), changes: {} }
const MISSING: Settled = {
  next: () => new Date(),
  changes: { deliveredVersion: null, deliveredAccess: null },
}

/**
 * What becomes of an item after the memory's answer to a change of it, the one place that decides
 * it. `stale`: it holds something newer, so the record stays and the item is looked at again in a
 * minute. `refused`: the record stays, and the change is tried again in an hour. `missing`: it holds
 * nothing of the document, or would not say its copy is gone, so the document is saved again at once
 * and its parts stay on record until then. Anything else took the change: `taken`.
 */
export function afterAnswer(outcome: SourceOutcome | undefined, taken: Settled): Settled {
  if (outcome === 'stale') return NEWER
  if (outcome === 'refused') return REFUSED
  if (outcome === 'missing') return MISSING
  return taken
}

/** Finishes claimed items, each as the memory's answer to it has it. */
export async function finishAnswered(
  rows: readonly SourceItemRow[],
  outcomes: ReadonlyMap<string, SourceOutcome>,
  taken: Settled
): Promise<void> {
  const groups = new Map<Settled, SourceItemRow[]>()
  for (const row of rows) {
    const settled = afterAnswer(outcomes.get(row.id), taken)
    groups.set(settled, [...(groups.get(settled) ?? []), row])
  }
  for (const [{ next, changes }, group] of groups) await finishItems(group, next, changes)
}

/** What is on record of a document gone at its source. */
export const GONE = {
  ...UNDELIVERED,
  ...CLEARED,
  status: 'gone',
  progress: null,
} as const

/**
 * Gives documents new access, each the access of those `observersFor` says can open it. One the
 * memory will not retag must not keep its wider access, so it goes and answers as missing, to be
 * saved again.
 */
export async function retag(
  batch: Batch,
  rows: SourceItemRow[],
  observersFor: (row: SourceItemRow) => readonly SourceObserver[]
): Promise<Map<string, SourceOutcome>> {
  const { organizationId } = rows[0]
  const { observedAt } = batch
  const outcomes = await deliver(
    organizationId,
    rows.map((row) => ({
      itemId: row.id,
      action: 'retag',
      ...addressOf(row),
      access: accessOf(observersFor(row)),
      observedAt,
    })),
    batch
  )
  const refused = rows.filter((row) => outcomes.get(row.id) === 'refused')
  if (refused.length) {
    await deliver(
      organizationId,
      refused.map((row) => removalOf(row, observedAt)),
      batch
    )
    /** Whether or not the copy went: its parts stay on record, so their removal can go again. */
    for (const row of refused) outcomes.set(row.id, 'missing')
  }
  return outcomes
}

/**
 * Whether a failure ends the whole batch rather than one item of it. A request the memory failed is
 * counted, and ends the batch only once several items in a row have failed.
 */
export function isStop(batch: Batch, error: unknown): boolean {
  if (batch.signal?.aborted) return true
  if (error instanceof MemoryFailedError) return ++batch.run.memoryFailures >= MAX_MEMORY_FAILURES
  return error instanceof SourcePausedError
}

/** What becomes of an item that could not be settled by itself. */
type PutOff = (row: SourceItemRow, error: unknown) => Promise<void> | void

const putOffClaimed: PutOff = async (row, error) => {
  if (!(error instanceof MemoryFailedError))
    logger.error('An item could not be settled', {
      itemId: row.id,
      error: describeError(error),
    })
  await postpone(row, failureOf(error), {})
}

/**
 * Settles one item, putting it off when that fails for reasons of its own. The one that shows the
 * memory is down is put off too, so that it does not lead the next claim and stop it again.
 */
export async function alone(
  batch: Batch,
  row: SourceItemRow,
  work: () => Promise<void>,
  putOff: PutOff = putOffClaimed
): Promise<void> {
  try {
    await work()
  } catch (error) {
    const stops = isStop(batch, error)
    if (!stops || isOutage(batch, error)) await putOff(row, error)
    if (stops) throw error
  }
}

/** Whether a failure that stops a batch was the memory failing, not the batch being called off. */
export const isOutage = (batch: Batch, error: unknown) =>
  error instanceof MemoryFailedError && !batch.signal?.aborted

/**
 * Settles items in one request, then one at a time if that fails, so that one the memory cannot take
 * holds up none of the rest. The failed request is not counted: whose trouble it was is not known.
 */
export async function together(
  batch: Batch,
  rows: SourceItemRow[],
  work: (rows: SourceItemRow[]) => Promise<void>,
  putOff: PutOff = putOffClaimed
): Promise<void> {
  if (rows.length > 1) {
    try {
      await work(rows)
      return
    } catch (error) {
      if (!(error instanceof MemoryFailedError) && isStop(batch, error)) throw error
      batch.signal?.throwIfAborted()
    }
  }
  for (const row of rows) await alone(batch, row, () => work([row]), putOff)
}

/**
 * Borrows the connections that can see an item, the least recently used first, until one answers, so
 * that the work and each person's allowance are shared among everyone who has it. One that turns out
 * not to see it loses that observation. A document in a place has none of its own, so a few people
 * who can all see the place settle whether it is gone. Null when nobody sees the item.
 */
export async function borrow<T>(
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
    const limitedFor = (batch.run.limitedUntil.get(observer.id) ?? 0) - Date.now()
    if (limitedFor > 0) {
      failure = sooner(
        failure,
        new SourceCallError('rate_limited', 'Over its limit earlier in this run', {
          retryAfterMs: limitedFor,
        })
      )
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
        failure = sooner(failure, error)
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

/** A limit takes over any other failure, and of two limits the one that lifts first is waited for. */
function sooner(known: SourceCallError | undefined, limited: SourceCallError): SourceCallError {
  const waitOf = (error: SourceCallError) => error.retryAfterMs ?? MINUTE_MS
  return known?.kind === 'rate_limited' && waitOf(known) <= waitOf(limited) ? known : limited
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
  /** What the memory said when it failed, for the log. */
  cause?: Record<string, unknown>
}

/**
 * Only a refusal of the item, by the provider or the memory, or a failure of the crawler's own,
 * counts towards giving up on it.
 */
export function failureOf(error: unknown): ItemFailure {
  if (error instanceof MemoryFailedError)
    return {
      kind: 'unavailable',
      isOwn: false,
      cause: {
        ...describeError(error.cause),
        ...(error.cause instanceof SourceDeliveryError && { status: error.cause.status }),
      },
    }
  if (error instanceof SourceCallError) return { kind: error.kind, isOwn: error.isRefusal }
  if (error instanceof SourceDeliveryError) return { kind: 'rejected', isOwn: true }
  return { kind: 'failed', isOwn: true }
}

/**
 * Puts an item off after it could not be read or taken, a little longer each time. Only refusals of
 * the item, and failures of the crawler's own, count towards giving it up, so an outage in between
 * neither adds to them nor clears them.
 */
export async function postpone(
  row: SourceItemRow,
  { kind, isOwn, cause }: ItemFailure,
  changes: ItemChanges
): Promise<void> {
  const attempts = row.attempts + 1
  const refusals = row.refusals + (isOwn ? 1 : 0)
  const givenUp = refusals >= MAX_REFUSALS
  logger.warn('An item could not be refreshed', {
    itemId: row.id,
    provider: row.provider,
    kind,
    attempts,
    refusals,
    givenUp,
    ...(cause && { cause }),
  })
  const wait = givenUp
    ? row.isDocument
      ? GIVEN_UP_MS
      : MAX_DISCOVERY_MS
    : backoffWithJitter(attempts, null, { baseMs: MINUTE_MS, maxMs: MAX_BACKOFF_MS })
  await finishItems([row], new Date(Date.now() + wait), {
    ...changes,
    ...(givenUp ? CLEARED : { attempts, refusals }),
  })
}
