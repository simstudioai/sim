import { fileStem, rendered } from '@/lib/glean/import/files/render'
import {
  contentsToCommit,
  discardFiles,
  type StagedFiles,
  stageFiles,
} from '@/lib/glean/import/files/staging'
import { FileTransaction } from '@/lib/glean/import/files/transaction'
import { folderFor } from '@/lib/glean/import/folders'
import type { GleanItemWriter } from '@/lib/glean/import/writer'

/**
 * Brings a project's instruction file into the person's own workspace, word for word. It is kept
 * safe from the import as a document is once the person edits it.
 */
export const projectFileWriter: GleanItemWriter<'project_file', StagedFiles<'file'> | null> = {
  kind: 'project_file',
  stage: ({ person, item: { title, text } }) =>
    stageFiles(person, { file: rendered(`${fileStem(title)}.md`, 'text/markdown', text) }),
  async write(tx, { person, item, prior, destinations, staged }) {
    if (!staged?.files.file) return { outcome: 'waiting', reason: 'no_personal_workspace' }
    const files = await FileTransaction.open(tx, staged.workspaceId, person.userId)
    const result = await files.write(staged.files.file, prior, folderFor(item, destinations))
    await files.finish(contentsToCommit(staged))
    return result
  },
  async discard(staged) {
    if (staged) await discardFiles(staged)
  },
}
