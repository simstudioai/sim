import { db } from '@sim/db'
import {
  type SourceImportExtraObject,
  type SourceImportObjectRef,
  sourceImport,
  sourceImportItem,
  sourceImportRun,
} from '@sim/db/schema'
import { and, asc, eq, gt, isNotNull, isNull, ne, not, or, type SQL, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import type { RemoteAnswer, RemoteStore, RemoteTarget } from '@/lib/glean/import/kinds'
import { GLEAN_EDITED_IN_SIM_REASON } from '@/lib/glean/import/ledger'
import { readDiscoveryState } from '@/lib/glean/import/progress'
import { type GleanRunLease, itemStillDue, withRun } from '@/lib/glean/import/runs'
import { type GleanWriteResult, ledgerUpdateFor } from '@/lib/glean/import/writer'
import type { GleanItem, GleanItemKind } from '@/lib/glean/types'

/**
 * Writes to a store outside Sim's database, where no transaction covers both the object and the
 * item's record. Each call is approved in a short transaction that notes what is about to be sent,
 * sent right after it, and recorded in another. Whatever stops a worker in between, the note says
 * what may have landed, and the next run settles it.
 */

/** How long a call may take, approval included. Nothing sends it later. */
const CALL_TIMEOUT_MS = 30_000
/** Past this the approval is out of date: the worker was held up, and the person may have left. */
const APPROVAL_LASTS_MS = 5_000
/**
 * How long a save that was never answered is taken to be able to land still. Five minutes is what
 * the store asks for, after the half minute a call may take; the rest is room to spare.
 */
const SAVE_MAY_LAND_MS = 10 * 60_000

type ItemRow = typeof sourceImportItem.$inferSelect

/**
 * What the item notes of calls, among its extra objects. Each has the object's ID, when the call was
 * approved by the database's clock, and for a save the version it was of.
 */
interface CallNotes {
  /** A save whose answer is not recorded. */
  saving?: SourceImportObjectRef
  /** An earlier save that was never answered, kept because a later one's answer says nothing of it. */
  late_save?: SourceImportObjectRef
  /** A removal whose answer is not recorded. */
  removing?: SourceImportObjectRef
  /** The object this import took out. Its ID is never saved to again. */
  removed?: SourceImportObjectRef
}

const NOTE_KEYS = ['saving', 'late_save', 'removing', 'removed'] as const

function notesOf({ extraObjects }: ItemRow): CallNotes {
  const notes: CallNotes = {}
  for (const key of NOTE_KEYS) {
    const object = extraObjects.find((extra) => extra.key === key)?.object
    if (object) notes[key] = object
  }
  return notes
}

const asExtras = (notes: CallNotes): SourceImportExtraObject[] =>
  NOTE_KEYS.flatMap((key) => {
    const object = notes[key]
    return object ? [{ key, object, conflictCopy: null }] : []
  })

const hasNote = (key: keyof CallNotes) =>
  sql`${sourceImportItem.extraObjects} @> ${JSON.stringify([{ key }])}::jsonb`

async function databaseNow(tx: DbTransaction): Promise<Date> {
  const [row] = await tx.execute<{ ms: string }>(
    sql`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS ms`
  )
  return new Date(Number(row.ms))
}

const mayStillLand = (save: SourceImportObjectRef | undefined, now: Date) =>
  save !== undefined && now.getTime() - new Date(save.revision).getTime() < SAVE_MAY_LAND_MS

interface Approval {
  id: string
  at: number
  /** The notes as they were, for a call that is sure to have changed nothing. */
  before: CallNotes
}

async function lockItem(tx: DbTransaction, where: SQL | undefined): Promise<ItemRow | undefined> {
  const [row] = await tx.select().from(sourceImportItem).where(where).for('update')
  return row
}

const contextOf = (held: GleanRunLease, versionKey: string, { status }: ItemRow) => ({
  versionKey,
  runId: held.runId,
  now: new Date(),
  status,
})

/** Null when there is nothing to send, or not now, which is then recorded. */
async function approveSave(
  held: GleanRunLease,
  { objectType }: RemoteStore,
  target: RemoteTarget,
  seen: ItemRow
): Promise<Approval | null> {
  return withRun(held, 'share', async (tx) => {
    const isItem = eq(sourceImportItem.id, seen.id)
    const row = await lockItem(tx, and(isItem, itemStillDue(held)))
    if (!row) return null
    const before = notesOf(row)
    const now = await databaseNow(tx)
    const { saving, late_save: late, removing, removed } = before
    /** A slow save of other text could land on top of this one. */
    const isCrossed = [saving, late].some(
      (save) => mayStillLand(save, now) && save?.contentHash !== seen.versionKey
    )
    const reason =
      removing || isCrossed ? ('memory_unavailable' as const) : await target.refusal(tx)
    if (reason) {
      const update = ledgerUpdateFor(
        { outcome: 'waiting', reason },
        contextOf(held, seen.versionKey, row)
      )
      await tx
        .update(sourceImportItem)
        .set({ ...update, attempts: 0 })
        .where(isItem)
      return null
    }
    const id = row.simObjectId ?? target.recordId(row.id, removed?.id)
    const extraObjects = asExtras({
      ...before,
      saving: {
        type: objectType,
        id,
        revision: now.toISOString(),
        contentHash: seen.versionKey,
      },
      late_save: [saving, late].find((save) => mayStillLand(save, now)),
    })
    await tx.update(sourceImportItem).set({ extraObjects }).where(isItem)
    return { id, at: Date.now(), before }
  })
}

/** Null when the worker was held up for so long that the approval no longer counts. */
async function send(
  { at }: Approval,
  signal: AbortSignal,
  call: (signal: AbortSignal) => Promise<RemoteAnswer>
): Promise<RemoteAnswer | null> {
  const spent = Math.abs(Date.now() - at)
  if (spent > APPROVAL_LASTS_MS) return null
  return call(AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS - spent)]))
}

/** What an answer makes of the item, and the notes it leaves; null when it settles nothing. */
function settledBy(
  answer: RemoteAnswer,
  { objectType }: RemoteStore,
  id: string,
  row: ItemRow
): { result: GleanWriteResult; notes: CallNotes } | null {
  const { late_save } = notesOf(row)
  switch (answer.outcome) {
    case 'saved': {
      const object = { type: objectType, id, revision: answer.revision }
      const outcome = row.status === 'imported' ? ('updated' as const) : ('created' as const)
      return { result: { outcome, object }, notes: { late_save } }
    }
    case 'kept': {
      const unrecorded = { type: objectType, id, revision: answer.revision }
      return { result: { outcome: 'kept_sim_edit', unrecorded }, notes: { late_save } }
    }
    case 'deleted':
      return { result: { outcome: 'deleted_in_sim', unrecorded: true }, notes: { late_save } }
    case 'removed':
      return {
        result: { outcome: 'removed', isListed: row.goneAt === null },
        notes: { removed: { type: objectType, id, revision: new Date().toISOString() } },
      }
    default:
      return null
  }
}

async function settle(
  held: GleanRunLease,
  seen: ItemRow,
  apply: (row: ItemRow) => { result: GleanWriteResult; notes: CallNotes } | null,
  sourceCreatedAt = seen.sourceCreatedAt
): Promise<void> {
  await withRun(held, 'share', async (tx) => {
    const isItem = eq(sourceImportItem.id, seen.id)
    /** Ticked or not: what is in the store is there, and the record has to say so. */
    const row = await lockItem(tx, and(isItem, ne(sourceImportItem.status, 'deleted_in_sim')))
    const settled = row && apply(row)
    if (!row || !settled) return
    await tx
      .update(sourceImportItem)
      .set({
        ...ledgerUpdateFor(settled.result, contextOf(held, seen.versionKey, row)),
        extraObjects: asExtras(settled.notes),
        attempts: 0,
        sourceCreatedAt,
      })
      .where(isItem)
  })
}

/** Saves one item to the store. `waiting` when the store itself is in trouble. */
export async function saveRemotely(
  held: GleanRunLease,
  store: RemoteStore,
  seen: ItemRow,
  item: GleanItem,
  signal: AbortSignal
): Promise<'settled' | 'waiting' | 'unfinished'> {
  const target = await store.connect(held.person)
  const approval = await approveSave(held, store, target, seen)
  if (!approval) return 'settled'
  const answer = await send(approval, signal, (within) => target.save(approval.id, item, within))
  if (!answer) return 'unfinished'
  await settle(
    held,
    seen,
    (row) => {
      switch (answer.outcome) {
        case 'refused':
          return {
            result: { outcome: 'waiting', reason: answer.reason },
            notes: approval.before,
          }
        case 'rejected':
          return {
            result: { outcome: 'failed', reason: 'rejected', detail: answer.detail },
            notes: approval.before,
          }
        case 'unanswered':
          return {
            result: { outcome: 'waiting', reason: 'memory_unavailable' },
            notes: notesOf(row),
          }
        default:
          return settledBy(answer, store, approval.id, row)
      }
    },
    item.createdAt
  )
  const isDown =
    answer.outcome === 'unanswered' ||
    (answer.outcome === 'refused' && answer.reason === 'memory_unavailable')
  return isDown ? 'waiting' : 'settled'
}

/** Whether this run has seen everything of the kind that Glean has, so that what is gone is gone. */
async function hasWholeListing(held: GleanRunLease, kind: GleanItemKind): Promise<boolean> {
  const [row] = await db
    .select({ state: sourceImport.discoveryState, startedAt: sourceImportRun.createdAt })
    .from(sourceImportRun)
    .innerJoin(sourceImport, eq(sourceImport.id, sourceImportRun.importId))
    .where(eq(sourceImportRun.id, held.runId))
  const listedAt = row && readDiscoveryState(row.state)[kind]?.fullyListedAt
  return listedAt !== undefined && new Date(listedAt) >= row.startedAt
}

/**
 * What has to be taken out of the store: what Glean no longer has, if this run can tell; a removal
 * that was never settled; and a first save that may have landed after the person unticked the item.
 * What the person made their own in Sim stays.
 */
function toTakeOut(held: GleanRunLease, kind: GleanItemKind, isWhole: boolean): SQL | undefined {
  const isKept = sql`${sourceImportItem.reason} IS NOT DISTINCT FROM ${GLEAN_EDITED_IN_SIM_REASON}`
  const isGone = and(
    isNotNull(sourceImportItem.goneAt),
    or(and(isNotNull(sourceImportItem.simObjectId), not(isKept)), hasNote('saving'))
  )
  const isUnwanted = and(
    eq(sourceImportItem.selected, false),
    isNull(sourceImportItem.simObjectId),
    hasNote('saving')
  )
  return and(
    eq(sourceImportItem.importId, held.importId),
    eq(sourceImportItem.kind, kind),
    ne(sourceImportItem.status, 'deleted_in_sim'),
    or(isWhole ? isGone : undefined, hasNote('removing'), isUnwanted)
  )
}

export async function readTakeOuts(
  held: GleanRunLease,
  kind: GleanItemKind,
  { afterId, limit }: { afterId: string; limit: number }
): Promise<ItemRow[]> {
  const isWhole = await hasWholeListing(held, kind)
  return db
    .select()
    .from(sourceImportItem)
    .where(and(toTakeOut(held, kind, isWhole), gt(sourceImportItem.id, afterId)))
    .orderBy(asc(sourceImportItem.id))
    .limit(limit)
}

/** Takes one item out of the store, or leaves it for the next run to try. */
export async function removeRemotely(
  held: GleanRunLease,
  store: RemoteStore,
  seen: ItemRow,
  signal: AbortSignal
): Promise<void> {
  const target = await store.connect(held.person)
  const isWhole = await hasWholeListing(held, seen.kind as GleanItemKind)
  const approval = await withRun(held, 'share', async (tx): Promise<Approval | null> => {
    const isItem = eq(sourceImportItem.id, seen.id)
    const row = await lockItem(
      tx,
      and(isItem, toTakeOut(held, seen.kind as GleanItemKind, isWhole))
    )
    if (!row) return null
    const before = notesOf(row)
    const now = await databaseNow(tx)
    /** Sooner, the removal could find nothing and the save land after it. */
    if (mayStillLand(before.saving, now) || mayStillLand(before.late_save, now)) return null
    if (await target.refusal(tx)) return null
    const id = before.removing?.id ?? row.simObjectId ?? before.saving?.id
    if (!id) return null
    const removing = { type: store.objectType, id, revision: now.toISOString() }
    await tx
      .update(sourceImportItem)
      .set({
        extraObjects: asExtras({ ...before, removing }),
        /** So that it is looked at again if it returns, whatever becomes of this call. */
        handledVersionKey: null,
      })
      .where(isItem)
    return { id, at: Date.now(), before }
  })
  if (!approval) return
  const answer = await send(approval, signal, (within) =>
    target.remove(approval.id, seen.externalId, within)
  )
  if (!answer) return
  await settle(held, seen, (row) => settledBy(answer, store, approval.id, row))
}
