import { fileStem, rendered } from '@/lib/glean/import/files/render'
import { singleFileWriter } from '@/lib/glean/import/files/single-file-writer'

/** Brings a project's instruction file into Sim, word for word. */
export const projectFileWriter = singleFileWriter({
  kind: 'project_file',
  render: ({ title, text }) => ({
    file: rendered(`${fileStem(title)}.md`, 'text/markdown', text),
    notes: [],
  }),
})
