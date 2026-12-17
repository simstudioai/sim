import { renderProject } from '@/lib/glean/import/files/project'
import { singleFileWriter } from '@/lib/glean/import/files/single-file-writer'

/** Brings a Glean project into Sim as a page of links to what was in it. */
export const projectWriter = singleFileWriter({ kind: 'project', render: renderProject })
