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
  MAX_DISCOVERY_MS,
  MINUTE_MS,
  observersOf,
  retag,
  type Settled,
  together,
} from '@/lib/mothership/sources/batch'
import { MAX_DELIVERY_ITEMS, type SourceOutcome } from '@/lib/mothership/sources/delivery'
import {
  CLEARED,
  documentsIn,
  finishItems,
  type ItemChanges,
  makeDocumentsDue,
  recordNodes,
  requestHeldDocuments,
  requestItems,
  saveProgress,
  type SourceItemRow,
  type SourceObserver,
} from '@/lib/mothership/sources/items'
import { inheritsAccess, type SourceSession } from '@/lib/mothership/sources/types'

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
    try {
      await together(
        batch,
        stale,
        async (rows) => {
          for (const [id, outcome] of await retag(batch, rows, observers)) outcomes.set(id, outcome)
        },
        (row, error) => {
          logger.warn('A document could not be given its place access', {
            itemId: row.id,
            error: describeError(error),
          })
          failed.push(row.id)
        }
      )
    } finally {
      /** Each is put off by itself, also when the memory turned out to be down. */
      await requestItems(failed, new Date())
    }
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
  /**
   * A listing whose window moves with the clock, taken up again past the overlap with the last one,
   * would miss what changed at its start, so it starts over, once. A first listing goes on: what it
   * would miss is only the far end of its history.
   */
  const previous = progress.run
  const isDrifted =
    provider.relativeWindow === true &&
    progress.since !== undefined &&
    previous !== undefined &&
    previous.restarted !== true &&
    now - Date.parse(previous.startedAt) > OVERLAP_MS
  const run = isDrifted ? undefined : previous
  const restarted = isDrifted || previous?.restarted === true
  const startedAt = run?.startedAt ?? new Date(now).toISOString()
  const since = listSince(progress.since, Date.parse(startedAt))
  let cursor = run?.cursor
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
      run: { startedAt, cursor, ...(restarted && { restarted }) },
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
