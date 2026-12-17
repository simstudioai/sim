import { fileStem, type RenderedFile } from '@/lib/glean/import/files/render'
import {
  contentsToCommit,
  discardFiles,
  type StagedFiles,
  stageFiles,
} from '@/lib/glean/import/files/staging'
import { type FileOutcome, FileTransaction } from '@/lib/glean/import/files/transaction'
import { folderFor } from '@/lib/glean/import/folders'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanItemWriter, GleanPriorWrite } from '@/lib/glean/import/writer'
import type { GleanItemKind, GleanItemOf } from '@/lib/glean/types'

interface SingleFile {
  file: RenderedFile
  /** What the file leaves out of the item. */
  notes: GleanImportNote[]
}

interface SingleFileOptions<K extends GleanItemKind> {
  kind: K
  render(item: GleanItemOf<K>): SingleFile
  /** Whether each item gets a folder of its own, under its file's name. */
  hasOwnFolder?: boolean
  /** Whether what Sim has says more than Glean's newer version, so that it stays as it is. */
  keeps?(prior: GleanPriorWrite, notes: readonly GleanImportNote[]): boolean
}

type StagedSingleFile = StagedFiles<'file'> & Pick<SingleFile, 'notes'>

/**
 * Brings each item of a kind into the person's own workspace as one file, which is kept safe from
 * the import once the person edits it.
 */
export function singleFileWriter<K extends GleanItemKind>({
  kind,
  render,
  hasOwnFolder = false,
  keeps,
}: SingleFileOptions<K>): GleanItemWriter<K, StagedSingleFile | null> {
  return {
    kind,
    async stage({ person, item }) {
      const { file, notes } = render(item)
      const staged = await stageFiles(person, { file })
      return staged && { ...staged, notes }
    },
    async write(tx, { person, item, prior, destinations, staged }) {
      if (!staged?.files.file) return { outcome: 'waiting', reason: 'no_personal_workspace' }
      const files = await FileTransaction.open(tx, staged.workspaceId, person.userId)
      const landing = folderFor(item, destinations)
      /** Only a first write makes a file where it is told to, so only then is there one to make. */
      const folderId =
        hasOwnFolder && !prior ? await files.makeFolder(fileStem(item.title), landing) : landing
      const result: FileOutcome =
        prior && keeps?.(prior, staged.notes)
          ? { outcome: 'unchanged' }
          : await files.write(staged.files.file, prior, folderId)
      await files.finish(contentsToCommit(staged))
      switch (result.outcome) {
        case 'created':
        case 'updated':
        case 'conflict_copy':
          return { ...result, notes: staged.notes }
        /** Nothing was written, so what was said of the file that is there still holds. */
        default:
          return result
      }
    },
    async discard(staged) {
      if (staged) await discardFiles(staged)
    },
  }
}
