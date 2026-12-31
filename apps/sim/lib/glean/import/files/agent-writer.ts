import { renderAgent } from '@/lib/glean/import/files/agent'
import { singleFileWriter } from '@/lib/glean/import/files/single-file-writer'
import type { GleanImportNote } from '@/lib/glean/import/ledger'

const MISSING: GleanImportNote = 'instructions_missing'

/** Brings a Glean agent into Sim as a file to rebuild it from. It never makes a Sim agent. */
export const agentFileWriter = singleFileWriter({
  kind: 'agent',
  render: renderAgent,
  /** What Sim has is worth more than a later summary, which Glean gives once it says less. */
  keeps: (prior, notes) => !prior.notes.includes(MISSING) && notes.includes(MISSING),
})
