import type {
  SourceImportExtraObject,
  SourceImportItemStatus,
  SourceImportObjectRef,
  sourceImportItem,
} from '@sim/db/schema'
import type { DbTransaction } from '@/lib/db/types'
import {
  GLEAN_EDITED_IN_SIM_REASON,
  type GleanFailReason,
  type GleanImportNote,
  type GleanSkipReason,
  type GleanWaitReason,
} from '@/lib/glean/import/ledger'
import type { GleanItemKind, GleanItemOf } from '@/lib/glean/types'

/** What the import last wrote for an item. */
export interface GleanPriorWrite {
  object: SourceImportObjectRef
  /** The copy beside an object the person edited, if one was ever written. */
  conflictCopy: SourceImportObjectRef | null
  extraObjects: SourceImportExtraObject[]
  /** What the item is recorded as missing. */
  notes: readonly string[]
}

/** The person whose own import it is. Such an import never writes for anyone else. */
export interface GleanImportPerson {
  organizationId: string
  userId: string
}

interface GleanStageInput<K extends GleanItemKind> {
  person: GleanImportPerson
  /**
   * Stable for the item, so staging it again reuses what an interrupted attempt left, and a store
   * outside Sim's database can refuse to take the same write twice.
   */
  ledgerItemId: string
  item: GleanItemOf<K>
}

export interface GleanWriteInput<K extends GleanItemKind, Staged> extends GleanStageInput<K> {
  /** Read while the item's record is locked; null the first time the item is written. */
  prior: GleanPriorWrite | null
  /** The folders the import made for the person, by role. */
  destinations: Readonly<Record<string, string>>
  staged: Staged
}

export type GleanWriteResult =
  | {
      outcome: 'created' | 'updated'
      object: SourceImportObjectRef
      extraObjects?: SourceImportExtraObject[]
      /** What this write left out. It replaces what an earlier write said; none means nothing was. */
      notes?: GleanImportNote[]
    }
  /** Sim already holds this version. */
  | {
      outcome: 'unchanged'
      extraObjects?: SourceImportExtraObject[]
      /** What Sim's version leaves out of this one. Unless given, what was said before stands. */
      notes?: GleanImportNote[]
    }
  /** The person edited the object, so Glean's version went into a separate copy beside it. */
  | {
      outcome: 'conflict_copy'
      copy: SourceImportObjectRef
      extraObjects?: SourceImportExtraObject[]
      /** What the copy left out. It replaces what an earlier write said. */
      notes?: GleanImportNote[]
    }
  /** The person edited the object, and nothing they or an earlier import put there was changed. */
  | {
      outcome: 'kept_sim_edit'
      /**
       * Given when something the object never had was added to it. Its revision covers what was
       * added and still tells the person's edit from the import's own writes.
       */
      object?: SourceImportObjectRef
      extraObjects?: SourceImportExtraObject[]
      /** Given with `object`, for the whole object as it now is. It replaces what was said before. */
      notes?: GleanImportNote[]
    }
  /** The person deleted the object. It is never written again. */
  | { outcome: 'deleted_in_sim' }
  | { outcome: 'skipped'; reason: GleanSkipReason; detail?: string }
  | { outcome: 'waiting'; reason: GleanWaitReason }
  | { outcome: 'failed'; reason: GleanFailReason; detail: string }

/**
 * What can also become of an item in a store outside Sim's database. The call that made its object
 * may never have been answered, so that the record may know of none.
 */
export type GleanRemoteResult =
  | { outcome: 'kept_sim_edit'; unrecorded: SourceImportObjectRef }
  | { outcome: 'deleted_in_sim'; unrecorded: true }
  /** Glean no longer has it and neither has Sim. If it is listed again, it starts over. */
  | { outcome: 'removed'; isListed: boolean }

/**
 * Turns one kind of Glean item into Sim objects. The import calls every kind the same way, and owns
 * the transaction and the item's record: a writer never reads or writes the ledger.
 */
export interface GleanItemWriter<K extends GleanItemKind, Staged = undefined> {
  kind: K
  /** Work that cannot run in a transaction, such as storing a file's bytes. */
  stage?(input: GleanStageInput<K>): Promise<Staged>
  /**
   * Runs in the import's transaction, after the item's record is locked. It compares each object's
   * current revision with `prior` under that object's own lock, and never overwrites an edit.
   */
  write(tx: DbTransaction, input: GleanWriteInput<K, Staged>): Promise<GleanWriteResult>
  /** Undoes `stage` when the transaction did not commit. */
  discard?(staged: Staged): Promise<void>
}

/** Outcomes that say what became of a Sim object the item already has. */
const OUTCOMES_OF_AN_IMPORTED_ITEM: ReadonlySet<(GleanWriteResult | GleanRemoteResult)['outcome']> =
  new Set(['updated', 'unchanged', 'conflict_copy', 'kept_sim_edit', 'deleted_in_sim'])

type GleanItemRecord = typeof sourceImportItem.$inferInsert

type GleanLedgerUpdate = Partial<
  Pick<
    GleanItemRecord,
    | 'status'
    | 'reason'
    | 'detail'
    | 'notes'
    | 'handledVersionKey'
    | 'simObjectType'
    | 'simObjectId'
    | 'simRevision'
    | 'contentHash'
    | 'conflictObjectId'
    | 'conflictRevision'
    | 'conflictContentHash'
    | 'extraObjects'
    | 'importedAt'
  >
> &
  Pick<GleanItemRecord, 'settledRunId' | 'updatedAt'>

export interface GleanLedgerContext {
  /** The Glean version the worker read. Not the item's listed version, which may have moved on since. */
  versionKey: string
  runId: string
  now: Date
  /** The item's status before this write, read while its record is locked. */
  status: SourceImportItemStatus
}

/**
 * What a write's outcome changes in the item's record. Every kind is recorded through here, so the
 * rules that protect a person's work hold for all of them: an edit made in Sim is never taken for
 * the import's own write, an item deleted in Sim is final, and an imported item stays imported.
 *
 * @throws If the outcome cannot follow the item's status: anything at all for an item deleted in
 * Sim, an outcome about an existing Sim object for an item that has none, or a second object for
 * an item that has one. Recording any of them would lose track of an item or of an object.
 */
export function ledgerUpdateFor(
  result: GleanWriteResult | GleanRemoteResult,
  context: GleanLedgerContext
): GleanLedgerUpdate {
  if (context.status === 'deleted_in_sim') {
    throw new Error('An item deleted in Sim is never written again')
  }
  const wasImported = context.status === 'imported'
  if (
    !wasImported &&
    !('unrecorded' in result) &&
    OUTCOMES_OF_AN_IMPORTED_ITEM.has(result.outcome)
  ) {
    throw new Error(`An item that was never imported cannot be ${result.outcome}`)
  }
  if (wasImported && result.outcome === 'created') {
    throw new Error('An imported item already has its Sim object')
  }
  const base = { settledRunId: context.runId, updatedAt: context.now }
  const settled = { ...base, handledVersionKey: context.versionKey }
  const unlessImported = (status: SourceImportItemStatus): SourceImportItemStatus =>
    wasImported ? 'imported' : status
  const extras = (extraObjects?: SourceImportExtraObject[]) =>
    extraObjects === undefined ? {} : { extraObjects }

  switch (result.outcome) {
    case 'created':
    case 'updated':
      return {
        ...settled,
        ...extras(result.extraObjects),
        notes: result.notes ?? [],
        status: 'imported',
        reason: null,
        detail: null,
        simObjectType: result.object.type,
        simObjectId: result.object.id,
        simRevision: result.object.revision,
        contentHash: result.object.contentHash ?? null,
        importedAt: context.now,
      }
    case 'unchanged':
      return {
        ...settled,
        ...extras(result.extraObjects),
        ...(result.notes && { notes: result.notes }),
        reason: null,
        detail: null,
      }
    case 'conflict_copy':
      return {
        ...settled,
        ...extras(result.extraObjects),
        notes: result.notes ?? [],
        reason: GLEAN_EDITED_IN_SIM_REASON,
        detail: null,
        conflictObjectId: result.copy.id,
        conflictRevision: result.copy.revision,
        conflictContentHash: result.copy.contentHash ?? null,
      }
    case 'kept_sim_edit': {
      const kept = { ...settled, reason: GLEAN_EDITED_IN_SIM_REASON, detail: null }
      if ('unrecorded' in result) {
        if (wasImported) return kept
        const { type, id, revision } = result.unrecorded
        return {
          ...kept,
          status: 'imported',
          simObjectType: type,
          simObjectId: id,
          simRevision: revision,
          importedAt: context.now,
        }
      }
      return {
        ...kept,
        ...extras(result.extraObjects),
        ...(result.object && {
          simRevision: result.object.revision,
          contentHash: result.object.contentHash ?? null,
          importedAt: context.now,
        }),
        ...(result.notes && { notes: result.notes }),
      }
    }
    case 'removed':
      return {
        ...base,
        /** Not settled while Glean lists it, so that this run can still bring it. */
        settledRunId: result.isListed ? null : context.runId,
        handledVersionKey: null,
        notes: [],
        status: result.isListed ? 'found' : 'skipped',
        reason: result.isListed ? null : 'removed_in_source',
        detail: null,
        simObjectType: null,
        simObjectId: null,
        simRevision: null,
        contentHash: null,
        importedAt: null,
      }
    case 'deleted_in_sim':
      return { ...settled, status: 'deleted_in_sim', reason: null, detail: null }
    case 'skipped':
      return {
        ...settled,
        status: unlessImported('skipped'),
        reason: result.reason,
        detail: result.detail ?? null,
      }
    case 'waiting':
      return { ...base, status: unlessImported('waiting'), reason: result.reason, detail: null }
    case 'failed':
      return {
        ...settled,
        status: unlessImported('failed'),
        reason: result.reason,
        detail: result.detail,
      }
  }
}
