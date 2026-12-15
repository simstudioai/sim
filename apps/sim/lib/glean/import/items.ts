import { db } from '@sim/db'
import { gleanImportItem } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { describeError, isPostgresCommitRejection } from '@sim/utils/errors'
import { sanitizeForJsonb, truncate } from '@sim/utils/string'
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { itemFailed, itemPending } from '@/lib/glean/import/conditions'
import type { GleanKindImport, PreparedGleanItem } from '@/lib/glean/import/kinds'
import type { GleanWaitReason } from '@/lib/glean/import/ledger'
import { meetingParts } from '@/lib/glean/import/meeting-parts'
import type { GleanRunProgress } from '@/lib/glean/import/progress'
import {
  type GleanRunLease,
  GleanRunLostError,
  saveProgressInTx,
  withRun,
} from '@/lib/glean/import/runs'
import { GleanRegistrationError, GleanSignInError } from '@/lib/glean/import/source'
import {
  type GleanPriorWrite,
  type GleanWriteResult,
  ledgerUpdateFor,
} from '@/lib/glean/import/writer'
import type { GleanItemKind, GleanItemRef, GleanSession } from '@/lib/glean/types'
import { ConnectorSourceError } from '@/connectors/source-error'

const logger = createLogger('GleanImportItems')

/** Attempts in a row that may end without an outcome before the item is given up as failed. */
const MAX_UNFINISHED_ATTEMPTS = 5
const DETAIL_MAX_LENGTH = 480

type ItemRow = typeof gleanImportItem.$inferSelect

/** The next items the run has to bring over, in the order of their IDs. */
export function readQueue(
  held: GleanRunLease,
  progress: GleanRunProgress,
  kind: GleanItemKind,
  { afterId, limit }: { afterId: string; limit: number }
): Promise<ItemRow[]> {
  return db
    .select()
    .from(gleanImportItem)
    .where(
      and(
        eq(gleanImportItem.importId, held.importId),
        eq(gleanImportItem.kind, kind),
        itemPending,
        gt(gleanImportItem.id, afterId),
        sql`${gleanImportItem.settledRunId} IS DISTINCT FROM ${held.runId}`,
        held.trigger === 'retry' ? itemFailed : undefined,
        progress.retryIds ? inArray(gleanImportItem.id, progress.retryIds) : undefined
      )
    )
    .orderBy(asc(gleanImportItem.id))
    .limit(limit)
}

function refOf(row: ItemRow): GleanItemRef {
  const fields = {
    externalId: row.externalId,
    versionKey: row.versionKey,
    title: row.title,
    sourceUrl: row.sourceUrl ?? undefined,
    updatedAt: row.gleanUpdatedAt ?? undefined,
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
  }
}

/**
 * Why Glean could not be read just now. A lost sign-in is the whole run's trouble, not the item's,
 * so it is thrown.
 */
export function gleanTrouble(error: unknown): GleanWaitReason {
  if (
    error instanceof GleanSignInError ||
    error instanceof GleanRegistrationError ||
    error instanceof GleanRunLostError
  ) {
    throw error
  }
  if (error instanceof ConnectorSourceError) {
    if (error.category === 'authorization') throw new GleanSignInError('needs_reauth')
    if (error.category === 'rate_limit') return 'rate_limited'
  }
  return 'glean_unavailable'
}

/** Sim's own refusal, which trying again would only repeat; null for anything that may pass. */
function refusalOf(error: unknown): GleanWriteResult | null {
  if (!(error instanceof OrchestrationError)) return null
  if (!['validation', 'payload_too_large', 'forbidden'].includes(error.code)) return null
  return { outcome: 'failed', reason: 'rejected', detail: error.message }
}

function boundedDetail(result: GleanWriteResult): GleanWriteResult {
  if (result.outcome !== 'failed' && result.outcome !== 'skipped') return result
  if (result.detail === undefined) return result
  return { ...result, detail: truncate(sanitizeForJsonb(result.detail), DETAIL_MAX_LENGTH) }
}

/**
 * What came of one attempt. `waiting` is Glean's doing and counts towards stopping for a while;
 * `unfinished` left the item as it was, to be tried again.
 */
export type ItemAttempt = 'settled' | 'waiting' | 'unfinished'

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
  ) => Promise<GleanWriteResult>
): Promise<GleanWriteResult['outcome'] | null> {
  return withRun(held, 'share', async (tx) => {
    const [row] = await tx
      .select()
      .from(gleanImportItem)
      .where(eq(gleanImportItem.id, seen.id))
      .for('update')
    if (!row?.pending || row.settledRunId === held.runId) return null
    const result = boundedDetail(await write(tx, priorOf(row)))
    const update = ledgerUpdateFor(result, {
      versionKey: seen.versionKey,
      runId: held.runId,
      now: new Date(),
      status: row.status,
    })
    await tx
      .update(gleanImportItem)
      .set({ ...update, attempts: 0 })
      .where(eq(gleanImportItem.id, seen.id))
    return result.outcome
  })
}

const record = (held: GleanRunLease, row: ItemRow, result: GleanWriteResult) =>
  settle(held, row, async () => result)

/** Reads one item from Glean, writes it to Sim and records what came of it. */
export async function importItem(
  held: GleanRunLease,
  session: GleanSession,
  kindImport: GleanKindImport,
  row: ItemRow,
  destinations: Readonly<Record<string, string>>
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
  await db
    .update(gleanImportItem)
    .set({ attempts: sql`${gleanImportItem.attempts} + 1` })
    .where(eq(gleanImportItem.id, row.id))

  let read: Awaited<ReturnType<GleanSession['read']>>
  try {
    read = await session.read(refOf(row))
  } catch (error) {
    const reason = gleanTrouble(error)
    logger.warn('Glean item could not be read now', { itemId: row.id, kind: row.kind, reason })
    await record(held, row, { outcome: 'waiting', reason })
    return 'waiting'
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
  if (item.createdAt) {
    await db
      .update(gleanImportItem)
      .set({ gleanCreatedAt: item.createdAt })
      .where(eq(gleanImportItem.id, row.id))
  }

  let prepared: PreparedGleanItem | undefined
  let written = false
  try {
    prepared = await kindImport.prepare({ person: held.person, ledgerItemId: row.id, item })
    const { write } = prepared
    const outcome = await settle(held, row, async (tx, prior) => {
      const result = await write(tx, { prior, destinations })
      written = true
      return result
    })
    if (outcome === null) await discard(prepared, row)
    return 'settled'
  } catch (error) {
    /** Once the writer is done, only a COMMIT known to have failed means its bytes are unused. */
    if (prepared && (!written || isPostgresCommitRejection(error))) await discard(prepared, row)
    if (
      error instanceof GleanRunLostError ||
      error instanceof GleanSignInError ||
      error instanceof GleanRegistrationError
    ) {
      throw error
    }
    const refusal = refusalOf(error)
    if (refusal) {
      await record(held, row, refusal)
      return 'settled'
    }
    logger.error('Glean item could not be written', {
      itemId: row.id,
      kind: row.kind,
      error: describeError(error),
    })
    return 'unfinished'
  }
}

async function discard(prepared: PreparedGleanItem, row: ItemRow): Promise<void> {
  try {
    await prepared.discard()
  } catch (error) {
    logger.error('What an item had staged could not be undone', {
      itemId: row.id,
      error: describeError(error),
    })
  }
}

/** Glean says the item was deleted since it was listed. What Sim has of it stays. */
async function markGone(held: GleanRunLease, row: ItemRow): Promise<void> {
  await withRun(held, 'share', async (tx) => {
    const now = new Date()
    await tx
      .update(gleanImportItem)
      .set({ goneAt: now, attempts: 0, settledRunId: held.runId, updatedAt: now })
      .where(eq(gleanImportItem.id, row.id))
  })
}

/** Puts a batch off to a later run without asking Glean for it. */
export async function putOff(
  held: GleanRunLease,
  progress: GleanRunProgress,
  rows: ItemRow[],
  reason: GleanWaitReason
): Promise<void> {
  await withRun(held, 'update', async (tx) => {
    const now = new Date()
    const current = await tx
      .select()
      .from(gleanImportItem)
      .where(
        inArray(
          gleanImportItem.id,
          rows.map(({ id }) => id)
        )
      )
      .orderBy(asc(gleanImportItem.id))
      .for('update')
    for (const row of current) {
      if (!row.pending) continue
      const update = ledgerUpdateFor(
        { outcome: 'waiting', reason },
        { versionKey: row.versionKey, runId: held.runId, now, status: row.status }
      )
      await tx
        .update(gleanImportItem)
        .set({ ...update, attempts: 0 })
        .where(eq(gleanImportItem.id, row.id))
    }
    await saveProgressInTx(tx, held, progress)
  })
}
