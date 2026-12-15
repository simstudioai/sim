import type { DbTransaction } from '@/lib/db/types'
import type {
  GleanImportPerson,
  GleanItemWriter,
  GleanWriteInput,
  GleanWriteResult,
} from '@/lib/glean/import/writer'
import type { GleanItem, GleanItemKind, GleanItemOf } from '@/lib/glean/types'

/** The order kinds are brought in: what people would miss most comes first. */
const KIND_ORDER: readonly GleanItemKind[] = [
  'meeting',
  'artifact',
  'memory',
  'chat',
  'go_link',
  'project',
  'agent',
  'skill',
]

/** One item, staged and ready to be written in the import's transaction. */
export interface PreparedGleanItem {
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
  /** Whether its items land in the person's own workspace, which they may not have yet. */
  landsInWorkspace: boolean
  prepare(input: {
    person: GleanImportPerson
    ledgerItemId: string
    item: GleanItem
  }): Promise<PreparedGleanItem>
}

/** Joins a writer to the import, keeping what it staged to itself. */
export function importWith<K extends GleanItemKind, Staged>(
  writer: GleanItemWriter<K, Staged>,
  { landsInWorkspace }: Pick<GleanKindImport, 'landsInWorkspace'>
): GleanKindImport {
  return {
    kind: writer.kind,
    landsInWorkspace,
    async prepare({ item, ...input }) {
      if (item.kind !== writer.kind) {
        throw new Error(`Glean returned a ${item.kind} in place of a ${writer.kind}`)
      }
      const stageInput = { ...input, item: item as GleanItemOf<K> }
      const staged = (await writer.stage?.(stageInput)) as Staged
      return {
        write: (tx, rest) => writer.write(tx, { ...stageInput, ...rest, staged }),
        discard: async () => writer.discard?.(staged),
      }
    },
  }
}

/** What is importable, in the order it is brought in. */
export function inImportOrder(imports: readonly GleanKindImport[]): GleanKindImport[] {
  return [...imports].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
}
