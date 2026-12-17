import { renderChat } from '@/lib/glean/import/files/chat'
import {
  contentsToCommit,
  discardFiles,
  type StagedFiles,
  stageFiles,
} from '@/lib/glean/import/files/staging'
import { FileTransaction } from '@/lib/glean/import/files/transaction'
import { folderFor } from '@/lib/glean/import/folders'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanItemWriter } from '@/lib/glean/import/writer'

interface StagedChat extends StagedFiles<'chat'> {
  notes: GleanImportNote[]
}

/**
 * Brings an Assistant chat into the person's own workspace as a file to read. It never makes a Sim
 * chat, and the file is kept safe from the import as a document is once the person edits it.
 */
export const chatFileWriter: GleanItemWriter<'chat', StagedChat | null> = {
  kind: 'chat',
  async stage({ person, item }) {
    const { file, notes } = renderChat(item)
    const staged = await stageFiles(person, { chat: file })
    return staged && { ...staged, notes }
  },
  async write(tx, { person, item, prior, destinations, staged }) {
    if (!staged?.files.chat) return { outcome: 'waiting', reason: 'no_personal_workspace' }
    const files = await FileTransaction.open(tx, staged.workspaceId, person.userId)
    const result = await files.write(staged.files.chat, prior, folderFor(item, destinations))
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
