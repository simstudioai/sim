import { renderAgent } from '@/lib/glean/import/files/agent'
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

interface StagedAgent extends StagedFiles<'agent'> {
  notes: GleanImportNote[]
}

/**
 * Brings a Glean agent into the person's own workspace as a file to rebuild it from. It never makes
 * a Sim agent, and the file is kept safe from the import as a document is once the person edits it.
 */
export const agentFileWriter: GleanItemWriter<'agent', StagedAgent | null> = {
  kind: 'agent',
  async stage({ person, item }) {
    const { file, notes } = renderAgent(item)
    const staged = await stageFiles(person, { agent: file })
    return staged && { ...staged, notes }
  },
  async write(tx, { person, item, prior, destinations, staged }) {
    if (!staged?.files.agent) return { outcome: 'waiting', reason: 'no_personal_workspace' }
    const contents = contentsToCommit(staged)
    const files = await FileTransaction.open(tx, staged.workspaceId, person.userId)
    const result = await files.write(staged.files.agent, prior, folderFor(item, destinations))
    await files.finish(contents)
    switch (result.outcome) {
      case 'created':
      case 'updated':
        return { ...result, notes: staged.notes }
      case 'conflict_copy':
        /** The file beside the copy may have what the copy is missing. */
        return { ...result, notes: staged.notes.filter((note) => prior?.notes.includes(note)) }
      default:
        return result
    }
  },
  async discard(staged) {
    if (staged) await discardFiles(staged)
  },
}
