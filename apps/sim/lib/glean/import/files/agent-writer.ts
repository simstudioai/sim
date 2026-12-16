import { renderAgent } from '@/lib/glean/import/files/agent'
import {
  contentsToCommit,
  discardFiles,
  type StagedFiles,
  stageFiles,
} from '@/lib/glean/import/files/staging'
import { type FileOutcome, FileTransaction } from '@/lib/glean/import/files/transaction'
import { folderFor } from '@/lib/glean/import/folders'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanItemWriter } from '@/lib/glean/import/writer'

interface StagedAgent extends StagedFiles<'agent'> {
  notes: GleanImportNote[]
}

const MISSING: GleanImportNote = 'instructions_missing'
const lacksInstructions = ({ notes }: { notes: readonly string[] }) => notes.includes(MISSING)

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
    /** What Sim has is worth more than a later summary, which Glean gives once it says less. */
    const saysLess = prior !== null && !lacksInstructions(prior) && lacksInstructions(staged)
    const result: FileOutcome = saysLess
      ? { outcome: 'unchanged' }
      : await files.write(staged.files.agent, prior, folderFor(item, destinations))
    await files.finish(contents)
    switch (result.outcome) {
      case 'created':
      case 'updated':
      case 'conflict_copy':
        return { ...result, notes: staged.notes }
      default:
        return result
    }
  },
  async discard(staged) {
    if (staged) await discardFiles(staged)
  },
}
