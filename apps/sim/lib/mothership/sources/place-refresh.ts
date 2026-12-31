import { db } from '@sim/db'
import { assistantSourceItem } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { describeError } from '@sim/utils/errors'
import { and, asc, eq, gt, isNull, lt, ne, or, sql } from 'drizzle-orm'
import {
  accessHash,
  afterAnswer,
  type Batch,
  borrow,
  DAY_MS,
  GONE,
  HOUR_MS,
  isOutage,
  MAX_DISCOVERY_MS,
  MINUTE_MS,
  observersOf,
  retag,
  type Settled,
  together,
} from '@/lib/mothership/sources/batch'
import { MAX_DELIVERY_ITEMS, type SourceOutcome } from '@/lib/mothership/sources/delivery'
import { takeOutUnsettledCopies } from '@/lib/mothership/sources/document-refresh'
import {
  claimItem,
  CLEARED,
  documentsIn,
  findItems,
  finishItems,
  type ItemChanges,
  makeDocumentsDue,
  recordChanges,
  recordNodes,
  requestHeldDocuments,
  requestItems,
  requestUnmatchedDocuments,
  saveProgress,
  type SourceItemRow,
  type SourceObserver,
} from '@/lib/mothership/sources/items'
import { inheritsAccess, type SourceNode, type SourceSession } from '@/lib/mothership/sources/types'

const logger = createLogger('AssistantItemRefresh')

/** How far back a place's documents go when it is first listed. */
const HISTORY_MS = 90 * DAY_MS
/** Listings overlap by this much, so a change made while one ran is in the next. */
const OVERLAP_MS = 10 * MINUTE_MS
/** A busy place is listed every hour and a quiet one less and less often, down to twice a day. */
const MIN_DISCOVERY_MS = HOUR_MS
const DOCUMENTS_AT_ONCE = 5_000

/**
 * A place whose provider refused its listing where it was taken up again lists from the start next
 * time: the provider may no longer take the page it saved, which can expire or be tied to its query.
 */
export function startOver(row: SourceItemRow): ItemChanges {
  if (!row.progress?.run) return {}
  const { run, ...progress } = row.progress
  return { progress }
}

/** Passes a place's access on to its documents, then lists those that changed when it is time. */
export async function refreshPlace(batch: Batch, row: SourceItemRow): Promise<void> {
  const { provider, stopAt } = batch
  const observers = observersOf(batch, row)
  if (!observers.length) {
    while (await makeDocumentsDue(row, DOCUMENTS_AT_ONCE))
      if (Date.now() > stopAt) return finishItems([row], new Date())
    return finishItems([row], null, GONE)
  }
  if (!inheritsAccess(provider)) return finishItems([row], null, CLEARED)
  if (!(await retagPlace(batch, row, observers))) return finishItems([row], new Date())
  const passedOn = { deliveredAccess: accessHash(observers), ...CLEARED }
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
 * its listing. Should the memory turn out to be down, every document not yet given the access is
 * handed to its own claim, and the place takes it as passed on, so that the same few failing ones
 * do not stop it again each time. False when the time ran out first.
 */
async function retagPlace(
  batch: Batch,
  place: SourceItemRow,
  observers: readonly SourceObserver[]
): Promise<boolean> {
  const hash = accessHash(observers)
  if (place.deliveredAccess === hash) return true
  await requestHeldDocuments(place, hash)
  const taken: Settled = { next: null, changes: { deliveredAccess: hash } }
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
          eq(assistantSourceItem.partsLeft, false),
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
    let stopped: unknown
    try {
      await together(
        batch,
        stale,
        async (rows) => {
          for (const [id, outcome] of await retag(batch, rows, () => observers))
            outcomes.set(id, outcome)
        },
        (row, error) => {
          logger.warn('A document could not be given its place access', {
            itemId: row.id,
            error: describeError(error),
          })
          failed.push(row.id)
        }
      )
    } catch (error) {
      stopped = error
    }
    await requestItems(failed, new Date())
    /** No worker holds these, so each is asked for by when its answer says, and not finished. */
    const groups = new Map<Settled, SourceItemRow[]>()
    for (const row of stale) {
      if (!outcomes.has(row.id)) continue
      const settled = afterAnswer(outcomes.get(row.id), taken)
      groups.set(settled, [...(groups.get(settled) ?? []), row])
    }
    for (const [{ next, changes }, rows] of groups) {
      const by = typeof next === 'function' ? next(rows[0]) : next
      await requestItems(
        rows.map(({ id }) => id),
        by,
        changes
      )
    }
    if (stopped !== undefined) {
      if (isOutage(batch, stopped)) {
        await requestUnmatchedDocuments(place, hash)
        await recordChanges(place, { deliveredAccess: hash })
      }
      throw stopped
    }
    after = stale[stale.length - 1].id
    if (Date.now() > batch.stopAt) return false
  }
}

async function discoverDocuments(
  batch: Batch,
  session: SourceSession,
  row: SourceItemRow
): Promise<{ next: Date; changes: ItemChanges }> {
  const { provider, stopAt } = batch
  const now = Date.now()
  const progress = row.progress ?? {}
  const startedAt = progress.run?.startedAt ?? new Date(now).toISOString()
  const since = listSince(progress.since, Date.parse(startedAt))
  let cursor = progress.run?.cursor
  let changedAt = progress.changedAt ?? startedAt
  while (provider.discover) {
    const page = await provider.discover(session, row, { since, cursor })
    const moved = await claimMovedIn(row, page.nodes)
    let changed: number
    try {
      const here = observersOf(batch, row)
      await takeOutUnsettledCopies(
        { ...batch, observers: new Map(moved.map(({ id }) => [id, here])) },
        moved
      )
      changed = (
        await recordNodes(db, { organizationId: row.organizationId, provider }, page.nodes)
      ).changed
    } finally {
      await finishItems(moved, new Date())
    }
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

/**
 * Claims the documents a place's listing finds that were delivered from another place, so that the
 * copies of those whose readers differ here go before they are recorded here: reading them again
 * waits its turn, and someone who could see one only in its old place must not keep it meanwhile.
 * One a worker holds is left to it, as the listing asks for it again.
 */
async function claimMovedIn(
  place: SourceItemRow,
  nodes: readonly SourceNode[]
): Promise<SourceItemRow[]> {
  const documents = nodes.filter((node) => node.document)
  if (!documents.length) return []
  const known = await findItems(db, place.organizationId, place.provider, documents)
  const moved = [...known.values()].filter(
    (document) =>
      document.deliveredParts > 0 &&
      (document.parentType !== place.type || document.parentExternalId !== place.externalId)
  )
  const claimed = await Promise.all(moved.map(({ id }) => claimItem(id)))
  return claimed.filter((document) => document !== undefined)
}

/** Where a place's next listing starts: its history first, then what changed since the last. */
function listSince(since: string | undefined, startedAt: number): Date {
  return new Date(since ? Date.parse(since) - OVERLAP_MS : startedAt - HISTORY_MS)
}
