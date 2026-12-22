import { db } from '@sim/db'
import { sourceImportItem } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { describeError, isPostgresCommitRejection } from '@sim/utils/errors'
import { sanitizeForJsonb, truncateAtCodePoint } from '@sim/utils/string'
import { and, asc, eq, gt, inArray, ne, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { gleanFailureFields } from '@/lib/glean/errors'
import { itemMayBeRetried } from '@/lib/glean/import/conditions'
import { GleanFilesOffError } from '@/lib/glean/import/errors'
import type { GleanKindImport, PreparedGleanItem } from '@/lib/glean/import/kinds'
import { type GleanWaitReason, mayLag } from '@/lib/glean/import/ledger'
import { meetingParts } from '@/lib/glean/import/meeting-parts'
import type { GleanRunProgress } from '@/lib/glean/import/progress'
import { saveRemotely } from '@/lib/glean/import/remote'
import {
  type GleanRunLease,
  goneValues,
  itemDue,
  itemStillDue,
  lockImportRow,
  withRun,
} from '@/lib/glean/import/runs'
import { GleanRunStoppedError, gleanTrouble } from '@/lib/glean/import/source'
import {
  type GleanPriorWrite,
  type GleanWriteResult,
  ledgerUpdateFor,
} from '@/lib/glean/import/writer'
import type { GleanItem, GleanItemKind, GleanItemRef, GleanSession } from '@/lib/glean/types'

const logger = createLogger('GleanImportItems')

/** Attempts in a row that may end without an outcome before the item is given up as failed. */
const MAX_UNFINISHED_ATTEMPTS = 5
const DETAIL_MAX_LENGTH = 480

type ItemRow = typeof sourceImportItem.$inferSelect

/** The next items the run has to bring over, in the order of their IDs. */
export function readQueue(
  held: GleanRunLease,
  progress: GleanRunProgress,
  kind: GleanItemKind,
  { afterId, limit }: { afterId: string; limit: number }
): Promise<ItemRow[]> {
  return db
    .select()
    .from(sourceImportItem)
    .where(
      and(
        eq(sourceImportItem.importId, held.importId),
        eq(sourceImportItem.kind, kind),
        itemDue(held),
        gt(sourceImportItem.id, afterId),
        sql`${sourceImportItem.settledRunId} IS DISTINCT FROM ${held.runId}`,
        held.trigger === 'retry' ? itemMayBeRetried : undefined,
        progress.retryIds ? inArray(sourceImportItem.id, progress.retryIds) : undefined
      )
    )
    .orderBy(asc(sourceImportItem.id))
    .limit(limit)
}

export function refOf(row: ItemRow): GleanItemRef {
  const fields = {
    externalId: row.externalId,
    versionKey: row.versionKey,
    title: row.title,
    sourceUrl: row.sourceUrl ?? undefined,
    ownerEmail: row.ownerEmail ?? undefined,
    updatedAt: row.sourceUpdatedAt ?? undefined,
    ownedByCaller: row.ownedByCaller,
    previewNotes: row.previewNotes,
  }
  const kind = row.kind as GleanItemKind
  return kind === 'meeting' ? { ...fields, kind, parts: meetingParts(row) } : { ...fields, kind }
}

function priorOf(row: ItemRow): GleanPriorWrite | null {
  const { simObjectType: type, simObjectId: id, simRevision: revision } = row
  if (type === null || id === null || revision === null) return null
  return {
    object: { type, id, revision, contentHash: row.contentHash ?? undefined },
    conflictCopy:
      row.conflictObjectId === null || row.conflictRevision === null
        ? null
        : {
            type,
            id: row.conflictObjectId,
            revision: row.conflictRevision,
            contentHash: row.conflictContentHash ?? undefined,
          },
    extraObjects: row.extraObjects,
    notes: row.notes,
  }
}

/** What Sim itself refuses, which trying again now would only repeat; null for anything that may pass. */
function refusalOf(error: unknown): GleanWriteResult | null {
  if (error instanceof GleanFilesOffError) return { outcome: 'waiting', reason: 'files_off' }
  if (!(error instanceof OrchestrationError)) return null
  if (!['validation', 'payload_too_large', 'forbidden'].includes(error.code)) return null
  return { outcome: 'failed', reason: 'rejected', detail: error.message }
}

function boundedDetail(result: GleanWriteResult): GleanWriteResult {
  if (result.outcome !== 'failed') return result
  return {
    ...result,
    detail: truncateAtCodePoint(sanitizeForJsonb(result.detail), DETAIL_MAX_LENGTH),
  }
}

/**
 * What came of one attempt. `waiting` is Glean's doing and counts towards stopping for a while;
 * `unfinished` left the item as it was, to be tried again.
 */
export type ItemAttempt = 'settled' | 'waiting' | 'rate_limited' | 'unfinished'

/**
 * Commits an item's outcome with whatever it writes to Sim, while the run and the item are held:
 * an item another worker dealt with, or the person unticked meanwhile, is left alone.
 */
async function settle(
  held: GleanRunLease,
  seen: ItemRow,
  write: (
    tx: Parameters<PreparedGleanItem['write']>[0],
    prior: GleanPriorWrite | null
  ) => Promise<GleanWriteResult>,
  {
    item,
    alsoHold = [],
    onWritten,
  }: {
    /** What was read and written, unless nothing was. */
    item?: GleanItem
    alsoHold?: readonly string[]
    /** Called with everything written, so that only the commit is left to fail. */
    onWritten?: () => void
  } = {}
): Promise<GleanWriteResult['outcome'] | null> {
  const commit = async (tx: DbTransaction) => {
    const [row] = await tx
      .select()
      .from(sourceImportItem)
      .where(and(eq(sourceImportItem.id, seen.id), itemStillDue(held)))
      .for('update')
    if (!row || row.settledRunId === held.runId) return null
    const result = boundedDetail(await write(tx, priorOf(row)))
    /** It can be newer than what was listed, and a listing from before it must not undo it. */
    const newest = item &&
      mayLag(item.kind) && {
        versionKey: item.versionKey,
        sourceUpdatedAt: item.updatedAt ?? row.sourceUpdatedAt,
      }
    const update = ledgerUpdateFor(result, {
      versionKey: newest ? newest.versionKey : seen.versionKey,
      runId: held.runId,
      now: new Date(),
      status: row.status,
    })
    await tx
      .update(sourceImportItem)
      .set({
        ...update,
        ...newest,
        sourceCreatedAt: item ? item.createdAt : seen.sourceCreatedAt,
        attempts: 0,
      })
      .where(eq(sourceImportItem.id, seen.id))
    onWritten?.()
    return result.outcome
  }
  return withRun(held, 'share', commit, { alsoHold })
}

const record = (held: GleanRunLease, row: ItemRow, result: GleanWriteResult) =>
  settle(held, row, async () => result)

/** Reads one item from Glean, writes it to Sim and records what came of it. */
export async function importItem(
  held: GleanRunLease,
  session: GleanSession,
  kindImport: GleanKindImport,
  row: ItemRow,
  destinations: Readonly<Record<string, string>>,
  signal: AbortSignal
): Promise<ItemAttempt> {
  if (row.attempts >= MAX_UNFINISHED_ATTEMPTS) {
    await record(held, row, {
      outcome: 'failed',
      reason: 'rejected',
      detail: 'Sim could not save this item after several tries',
    })
    return 'settled'
  }
  /** Counted before the attempt, so one that takes the worker down with it is counted too. */
  const [due] = await withRun(held, 'share', (tx) =>
    tx
      .update(sourceImportItem)
      .set({ attempts: sql`${sourceImportItem.attempts} + 1` })
      .where(and(eq(sourceImportItem.id, row.id), itemStillDue(held)))
      .returning({ id: sourceImportItem.id })
  )
  if (!due) return 'settled'

  let read: Awaited<ReturnType<GleanSession['read']>>
  try {
    read = await session.read(refOf(row))
  } catch (error) {
    // Stopped while asking, which says nothing of the item: the next worker asks again.
    if (signal.aborted) return 'unfinished'
    const { reason } = gleanTrouble(error)
    logger.warn('Glean item could not be read now', {
      runId: held.runId,
      itemId: row.id,
      kind: row.kind,
      reason,
      ...gleanFailureFields(error),
    })
    await record(held, row, { outcome: 'waiting', reason })
    return reason === 'rate_limited' ? 'rate_limited' : 'waiting'
  }
  if (read.status === 'gone') {
    await markGone(held, row)
    return 'settled'
  }
  if (read.status === 'unreadable') {
    await record(held, row, { outcome: 'failed', reason: read.reason, detail: read.detail })
    return 'settled'
  }
  const { item } = read
  if ('remote' in kindImport) return saveRemotely(held, kindImport.remote, row, item, signal)

  let prepared: PreparedGleanItem | undefined
  let written = false
  try {
    prepared = await kindImport.prepare({ person: held.person, ledgerItemId: row.id, item })
    const { write } = prepared
    const outcome = await settle(held, row, (tx, prior) => write(tx, { prior, destinations }), {
      item,
      alsoHold: prepared.alsoHolds,
      onWritten: () => {
        written = true
      },
    })
    if (outcome === null) await discard(prepared, row)
    return 'settled'
  } catch (error) {
    // Once everything is written, only a COMMIT known to have failed means its bytes are unused.
    if (prepared && (!written || isPostgresCommitRejection(error))) await discard(prepared, row)
    if (error instanceof GleanRunStoppedError) throw error
    const refusal = refusalOf(error)
    if (refusal) {
      await record(held, row, refusal)
      return 'settled'
    }
    /** Not its message, which may name the file, and so what the person called the document. */
    const { name, code } = describeError(error)
    logger.error('Glean item could not be written', {
      runId: held.runId,
      itemId: row.id,
      kind: row.kind,
      name,
      code,
    })
    return 'unfinished'
  }
}

async function discard(prepared: PreparedGleanItem, row: ItemRow): Promise<void> {
  try {
    await prepared.discard()
  } catch (error) {
    const { name, code } = describeError(error)
    logger.error('What an item had staged could not be undone', { itemId: row.id, name, code })
  }
}

/** Glean says the item was deleted since it was listed. What Sim has of it stays. */
async function markGone(held: GleanRunLease, row: ItemRow): Promise<void> {
  await withRun(held, 'share', async (tx) => {
    const now = new Date()
    await tx
      .update(sourceImportItem)
      .set({ ...goneValues(held, now), attempts: 0, settledRunId: held.runId })
      .where(eq(sourceImportItem.id, row.id))
  })
}

/** Puts items off to a later run without asking Glean for them. */
export async function putOff(
  held: GleanRunLease,
  rows: ItemRow[],
  reason: GleanWaitReason
): Promise<void> {
  const ids = rows.map(({ id }) => id)
  await withRun(held, 'share', async (tx) => {
    const now = new Date()
    // As a change of selection does first, which may be about the same items.
    await lockImportRow(tx, held.importId)
    for (const wasImported of [true, false]) {
      /** Waiting settles no version, so which one the items are at makes no difference. */
      const update = ledgerUpdateFor(
        { outcome: 'waiting', reason },
        { versionKey: '', runId: held.runId, now, status: wasImported ? 'imported' : 'found' }
      )
      await tx
        .update(sourceImportItem)
        .set({ ...update, attempts: 0 })
        .where(
          and(
            inArray(sourceImportItem.id, ids),
            itemStillDue(held),
            wasImported
              ? eq(sourceImportItem.status, 'imported')
              : ne(sourceImportItem.status, 'imported')
          )
        )
    }
  })
}
