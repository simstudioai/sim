import { db } from '@sim/db'
import { assistantSourceItem } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { describeError } from '@sim/utils/errors'
import { randomInt } from '@sim/utils/random'
import { sanitizeForJsonb, truncateAtCodePoint } from '@sim/utils/string'
import { and, eq, sql } from 'drizzle-orm'
import type { SourceItem } from '@/lib/mothership/generated/memory-sources'
import {
  accessHash,
  accessOf,
  addressOf,
  afterAnswer,
  alone,
  type Batch,
  borrow,
  DAY_MS,
  deliver,
  type DeliveryContext,
  finishAnswered,
  GONE,
  HOUR_MS,
  isRefusalOfItems,
  isTakenBack,
  observersOf,
  REFUSED_RETRY_MS,
  removalOf,
  retag,
  type Settled,
  together,
} from '@/lib/mothership/sources/batch'
import { partsOf, withoutSecrets } from '@/lib/mothership/sources/content'
import { inRequests, type SourceOutcome } from '@/lib/mothership/sources/delivery'
import {
  CLEARED,
  finishItems,
  type ItemChanges,
  loadObservers,
  makeItemDue,
  recordChanges,
  recordNodes,
  type SourceItemRow,
  type SourceObserver,
  UNDELIVERED,
} from '@/lib/mothership/sources/items'
import {
  inheritsAccess,
  keepsDocuments,
  type SourceDocument,
  type SourceProvider,
} from '@/lib/mothership/sources/types'

const logger = createLogger('AssistantItemRefresh')

const URL_LENGTH = 2000
const TITLE_LENGTH = 1000
/** A document is open until it has been left alone this long. */
const SETTLE_MS = DAY_MS
/** How long reading waits once the memory says it takes no documents. */
const DOCUMENTS_OFF_MS = HOUR_MS

/** When a delivered document is read again though nothing says it changed. */
const rereadOf = (row: SourceItemRow) =>
  row.progress?.rereadAt ? new Date(row.progress.rereadAt) : null

/** What a refused save left, once it is taken away: its version kept, so it is read once it changes. */
const leftPartsTaken: Settled = {
  next: rereadOf,
  changes: { deliveredParts: 0, partsLeft: false, ...CLEARED },
}

/**
 * Settles the documents that need no reading: those nobody can see any more are removed, and those
 * whose access alone changed get the new one. Returns the documents still to be read.
 */
export async function passOnAccess(
  batch: Batch,
  documents: SourceItemRow[]
): Promise<SourceItemRow[]> {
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
    else if (row.partsLeft) leftOver.push(row)
    else if (row.deliveredParts && row.deliveredAccess !== accessHash(observers)) retagged.push(row)
    else settled.push(row)
  }
  await finishItems(settled, rereadOf, CLEARED)
  await together(batch, lost, (rows) => removeDocuments(batch, rows))
  await together(batch, leftOver, async (rows) =>
    finishAnswered(rows, await takeOutLeftParts(batch, rows), leftPartsTaken)
  )
  /** In one request, each with the access of its own readers, and settled by its own answer. */
  await together(batch, retagged, async (rows) => {
    const outcomes = await retag(batch, rows, (row) => observersOf(batch, row))
    for (const row of rows)
      await finishAnswered([row], outcomes, {
        next: rereadOf,
        changes: { deliveredAccess: accessHash(observersOf(batch, row)), ...CLEARED },
      })
  })
  return unread
}

/** Takes away what refused saves left. */
const takeOutLeftParts = (batch: Batch, rows: SourceItemRow[]) =>
  deliver(
    rows[0].organizationId,
    rows.map((row) => removalOf(row, batch.observedAt)),
    batch
  )

/**
 * Keeps what the memory holds of a document right while it cannot be read: who may open it is
 * passed on, and parts a refused save left are taken away.
 */
export async function passOnAccessAlone(batch: Batch, row: SourceItemRow): Promise<ItemChanges> {
  if (row.partsLeft)
    return afterAnswer((await takeOutLeftParts(batch, [row])).get(row.id), leftPartsTaken).changes
  const observers = observersOf(batch, row)
  if (!row.deliveredParts || !observers.length || row.deliveredAccess === accessHash(observers))
    return {}
  const outcomes = await retag(batch, [row], () => observers)
  return afterAnswer(outcomes.get(row.id), {
    next: null,
    changes: { deliveredAccess: accessHash(observers) },
  }).changes
}

/**
 * Puts off reading a document while documents are off, an hour at a time. What the memory holds of
 * it stays right meanwhile: an old copy of one that changed since goes, since a new reader would be
 * shown what it no longer says, and otherwise its access is passed on.
 */
export async function waitForDocuments(batch: Batch, row: SourceItemRow): Promise<void> {
  await alone(batch, row, async () => {
    const changes =
      row.deliveredParts && row.deliveredVersion !== row.version
        ? await takeOutOldCopy(batch, row)
        : await passOnAccessAlone(batch, row)
    await finishItems([row], new Date(Date.now() + DOCUMENTS_OFF_MS), changes)
  })
}

/** Removes the memory's copy of a document that changed since, to be saved anew. */
async function takeOutOldCopy(batch: Batch, row: SourceItemRow): Promise<ItemChanges> {
  const outcomes = await deliver(
    row.organizationId,
    [removalOf(row, new Date().toISOString())],
    batch
  )
  /** Not taken out, it is still the memory's, and is tried again when reading next waits. */
  return isTakenBack(outcomes.get(row.id)) ? UNDELIVERED : {}
}

/**
 * Takes out the copies of unread documents whose readers changed, as reading them has to wait:
 * someone who lost one must not keep it, nor someone new be shown what it may no longer say.
 */
export async function takeOutUnsettledCopies(batch: Batch, rows: SourceItemRow[]): Promise<void> {
  const unsettled = rows.filter(
    (row) =>
      row.isDocument &&
      row.deliveredParts > 0 &&
      row.deliveredAccess !== accessHash(observersOf(batch, row))
  )
  const observedAt = new Date().toISOString()
  await together(
    batch,
    unsettled,
    async (rows) => {
      const outcomes = await deliver(
        rows[0].organizationId,
        rows.map((row) => removalOf(row, observedAt)),
        batch
      )
      for (const row of rows)
        if (isTakenBack(outcomes.get(row.id))) await recordChanges(row, UNDELIVERED)
    },
    (row, error) =>
      logger.warn('A copy whose readers changed was not taken out', {
        itemId: row.id,
        error: describeError(error),
      })
  )
}

/**
 * Lets go of what is on record of a source's documents once it keeps only places. The memory is
 * told nothing, since it refuses any document item of such a source.
 */
function dropDocuments(rows: SourceItemRow[]): Promise<void> {
  return finishItems(rows, null, GONE)
}

async function removeDocuments(batch: Batch, rows: SourceItemRow[]): Promise<void> {
  const delivered = rows.filter((row) => row.deliveredParts)
  const outcomes = delivered.length
    ? await deliver(
        delivered[0].organizationId,
        delivered.map((row) => removalOf(row, batch.observedAt)),
        batch
      )
    : new Map<string, SourceOutcome>()
  await finishAnswered(rows, outcomes, { next: null, changes: GONE })
}

/** Reads a document that changed once, with a connection that can, and saves it. */
export async function refreshDocument(batch: Batch, row: SourceItemRow): Promise<void> {
  const { provider, observedAt } = batch
  if (!keepsDocuments(provider)) return dropDocuments([row])
  const read = await borrow(batch, row, (session) => provider.read(session, row))
  if (!read) return removeDocuments(batch, [row])
  const { answer } = read
  /** A document that moved is under its new id from now on. */
  if (answer && answer.node.externalId !== row.externalId) {
    await recordNodes(db, { organizationId: row.organizationId, provider }, [answer.node])
    return removeDocuments(batch, [row])
  }
  /**
   * One that moved to another place takes that place's access, which is loaded when it is next due.
   * Its copy goes first, as reading it again can wait, and someone who could see it only in its old
   * place must not keep it meanwhile.
   */
  const parent = answer?.node.parent
  if (
    inheritsAccess(provider) &&
    parent &&
    (parent.type !== row.parentType || parent.externalId !== row.parentExternalId)
  ) {
    const changes = row.deliveredParts ? await takeOutOldCopy(batch, row) : {}
    await recordNodes(db, { organizationId: row.organizationId, provider }, [answer.node])
    return finishItems([row], new Date(), changes)
  }
  const observers = observersOf(batch, row)
  const saved = answer && (await saveDocument(provider, row, answer, observers, observedAt, batch))
  if (!saved) {
    /** What may not be kept is remembered as seen, so it is not read again until it changes. */
    const outcomes = row.deliveredParts
      ? await deliver(row.organizationId, [removalOf(row, observedAt)], batch)
      : new Map<string, SourceOutcome>()
    return finishAnswered([row], outcomes, {
      next: null,
      changes: { ...GONE, status: 'active', deliveredVersion: row.version },
    })
  }
  const taken: Settled = { next: saved.next, changes: saved.changes }
  const settled = afterAnswer(saved.outcomes.includes('stale') ? 'stale' : undefined, taken)
  await finishItems([row], settled.next, settled.changes)
  /** What the memory refused, or took for older than what it has, has no access there to update. */
  if (settled !== taken || !inheritsAccess(provider) || saved.outcomes.includes('refused')) return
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
  context: DeliveryContext = {}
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
   * first, so that the document's removal goes when it does, whatever became of this save. It is
   * raised whoever holds the item now, as it only grows, so what a late worker sends counts too.
   */
  const isRaised = parts.length > row.deliveredParts
  if (isRaised)
    await db
      .update(assistantSourceItem)
      .set({
        deliveredParts: sql`greatest(${assistantSourceItem.deliveredParts}, ${parts.length})`,
      })
      .where(eq(assistantSourceItem.id, row.id))
  const outcomes: SourceOutcome[] = []
  for (const [index, request] of inRequests(items).entries()) {
    const answered = await deliver(row.organizationId, request, context).catch(
      async (error: unknown) => {
        /**
         * Refused outright, the first request left nothing there to take away. Put back only while
         * this worker holds the item and the count is its own: another worker may have counted
         * parts of its own since, one that took the item over or one whose hold ran out.
         */
        if (index === 0 && isRaised && isRefusalOfItems(error))
          await db
            .update(assistantSourceItem)
            .set({ deliveredParts: row.deliveredParts })
            .where(
              and(
                eq(assistantSourceItem.id, row.id),
                eq(assistantSourceItem.leaseToken, row.leaseToken ?? ''),
                eq(assistantSourceItem.deliveredParts, parts.length)
              )
            )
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
   * What the memory refused is not kept, any part of it: it is remembered as seen, and read again
   * once it changes. Parts the memory would not take away either are left on record, `partsLeft`.
   */
  const isRefused = outcomes.includes('refused')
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
      context
    )
    isLeft = [...removed.values()].some((outcome) => !isTakenBack(outcome))
  }
  return {
    outcomes,
    next: isLeft ? new Date(Date.now() + REFUSED_RETRY_MS) : rereadAt,
    changes: {
      status: 'active',
      deliveredVersion: row.version,
      deliveredAccess: isRefused ? null : accessHash(observers),
      deliveredParts: isRefused
        ? isLeft
          ? Math.max(parts.length, row.deliveredParts)
          : 0
        : parts.length,
      partsLeft: isLeft,
      progress: rereadAt && { rereadAt: rereadAt.toISOString() },
      ...CLEARED,
    },
  }
}
