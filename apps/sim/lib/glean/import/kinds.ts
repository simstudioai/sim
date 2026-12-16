import type { DbTransaction } from '@/lib/db/types'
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

/** A kind of Glean item that Sim can import. */
export interface GleanKindImport {
  kind: GleanItemKind
  /** Whether the organization has what the items become; everywhere, unless said otherwise. */
  isAvailable(organizationId: string): Promise<boolean>
  prepare(input: {
    person: GleanImportPerson
    ledgerItemId: string
    item: GleanItem
  }): Promise<PreparedGleanItem>
}

/** Joins a writer to the import, keeping what it staged to itself. */
export function importWith<K extends GleanItemKind, Staged>(
  writer: GleanItemWriter<K, Staged>,
  {
    isAvailable = async () => true,
    alsoHolds = () => [],
  }: Partial<Pick<GleanKindImport, 'isAvailable'>> & {
    /** User IDs whose memberships are locked with the run, for the writer to ask about. */
    alsoHolds?: (staged: Staged) => readonly string[]
  } = {}
): GleanKindImport {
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
