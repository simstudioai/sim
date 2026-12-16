import type { SourceImportObjectType } from '@sim/db/schema'
import type { DbTransaction } from '@/lib/db/types'
import type { GleanWaitReason } from '@/lib/glean/import/ledger'
import type {
  GleanImportPerson,
  GleanItemWriter,
  GleanWriteInput,
  GleanWriteResult,
} from '@/lib/glean/import/writer'
import type { GleanItem, GleanItemKind, GleanItemOf } from '@/lib/glean/types'

/** One item, staged and ready to be written in the import's transaction. */
export interface PreparedGleanItem {
  /** Members the write needs to find as they are, besides the one it acts as. */
  alsoHolds: readonly string[]
  write(
    tx: DbTransaction,
    input: Pick<GleanWriteInput<GleanItemKind, unknown>, 'prior' | 'destinations'>
  ): Promise<GleanWriteResult>
  /** Undoes the staging when the transaction did not commit. */
  discard(): Promise<void>
}

interface GleanKind {
  kind: GleanItemKind
  /** Whether the organization has what the items become; everywhere, unless said otherwise. */
  isAvailable(organizationId: string): Promise<boolean>
}

/** A kind that Sim keeps itself, so an item and its record are written in one transaction. */
interface GleanWrittenKind extends GleanKind {
  prepare(input: {
    person: GleanImportPerson
    ledgerItemId: string
    item: GleanItem
  }): Promise<PreparedGleanItem>
}

/** What a store outside Sim's database says became of one call. */
export type RemoteAnswer =
  | { outcome: 'saved'; revision: string }
  /** The person changed the object in Sim, so the store left it alone. */
  | { outcome: 'kept'; revision: string }
  /** This call took the object out, or it never was there. */
  | { outcome: 'removed' }
  /** It had been deleted before the call, by the person as far as can be told. */
  | { outcome: 'deleted' }
  /** Nothing was changed, and a later call may do better. */
  | { outcome: 'refused'; reason: GleanWaitReason }
  /** Nothing was changed, and this version never will be taken. */
  | { outcome: 'rejected'; detail: string }
  /** No telling: the call may have done its work, or may still. */
  | { outcome: 'unanswered' }

/** The store as one person's items go into it. */
export interface RemoteTarget {
  /** Why nothing may be sent for them now. Asked in the transaction that approves each call. */
  refusal(tx: DbTransaction): Promise<GleanWaitReason | null>
  /** The ID an item's object gets, or the one after `removedId`, which can never be used again. */
  recordId(itemId: string, removedId: string | undefined): string
  save(id: string, item: GleanItem, signal: AbortSignal): Promise<RemoteAnswer>
  remove(id: string, externalId: string, signal: AbortSignal): Promise<RemoteAnswer>
}

export interface RemoteStore {
  objectType: SourceImportObjectType
  /** Why an item waits while the store is in trouble. */
  unavailable: GleanWaitReason
  connect(person: GleanImportPerson): Promise<RemoteTarget>
}

/** A kind that lives in a store of its own, where Glean's deletions are followed too. */
export interface GleanRemoteKind extends GleanKind {
  remote: RemoteStore
}

/** A kind of Glean item that Sim can import. */
export type GleanKindImport = GleanWrittenKind | GleanRemoteKind

/** Joins a writer to the import, keeping what it staged to itself. */
export function importWith<K extends GleanItemKind, Staged>(
  writer: GleanItemWriter<K, Staged>,
  {
    isAvailable = async () => true,
    alsoHolds = () => [],
  }: Partial<Pick<GleanKind, 'isAvailable'>> & {
    /** User IDs whose memberships are locked with the run, for the writer to ask about. */
    alsoHolds?: (staged: Staged) => readonly string[]
  } = {}
): GleanWrittenKind {
  return {
    kind: writer.kind,
    isAvailable,
    async prepare({ item, ...input }) {
      if (item.kind !== writer.kind) {
        throw new Error(`Glean returned a ${item.kind} in place of a ${writer.kind}`)
      }
      const stageInput = { ...input, item: item as GleanItemOf<K> }
      const staged = (await writer.stage?.(stageInput)) as Staged
      return {
        alsoHolds: alsoHolds(staged),
        write: (tx, rest) => writer.write(tx, { ...stageInput, ...rest, staged }),
        discard: async () => writer.discard?.(staged),
      }
    },
  }
}
