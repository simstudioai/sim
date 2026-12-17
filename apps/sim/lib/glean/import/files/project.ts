import {
  blocks,
  linkTo,
  plain,
  prose,
  quoted,
  type RenderedFile,
  renderedPage,
} from '@/lib/glean/import/files/render'
import { singleFileWriter } from '@/lib/glean/import/files/single-file-writer'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import { linksToGlean } from '@/lib/glean/links'
import type { GleanProjectEntry, GleanProjectItem } from '@/lib/glean/types'

const GLEAN_LINKS = 'The links to Glean itself only open while you have Glean.'

/** How a place is called where Glean's own word for it with a capital would not do. */
const SOURCES: Record<string, string> = {
  ANSWERS: 'Glean answer',
  COLLECTIONS: 'Glean project',
  GDRIVE: 'Google Drive',
  GITHUB: 'GitHub',
  SERVICENOW: 'ServiceNow',
  SHAREPOINT: 'SharePoint',
  WORKFLOWS: 'Glean agent',
}

const sourceName = (source: string) =>
  SOURCES[source.toUpperCase()] ??
  source.charAt(0).toUpperCase() + source.slice(1).toLowerCase().replaceAll('_', ' ')

/** An item under its name, or else its address. What a note says keeps its lines, set in below it. */
function entry({ isNote, title, url, source, description }: GleanProjectEntry): string {
  const address = linkTo(url)
  const name = title ?? url ?? (isNote ? 'Note' : '')
  const named = address ? `[${plain(name)}](${address})` : prose(name)
  const where = source && `(${plain(sourceName(source))})`
  const what = [named, where].filter(Boolean).join(' ')
  if (isNote && description) {
    return `- ${what}\n\n${quoted(description).replace(/^/gm, '  ')}\n`
  }
  return `- ${[what, description && prose(description)].filter(Boolean).join(': ')}`
}

function describeMissing(count: number): string | false {
  if (count === 0) return false
  return count === 1
    ? "_Glean has 1 more item in this project that it didn't give Sim._"
    : `_Glean has ${count} more items in this project that it didn't give Sim._`
}

/** Turns a Glean project into a page that lists what was in it. Each thing stays where it is. */
export function renderProject(item: GleanProjectItem): {
  file: RenderedFile
  notes: GleanImportNote[]
} {
  const { name, description, items, missing } = item
  const contents = blocks(
    description && quoted(description),
    items.map(entry).join('\n').trimEnd() || (missing === 0 && 'Nothing was in it.')
  )
  const leadsToGlean = linksToGlean(contents)
  const text = blocks(
    `# ${plain(name)}`,
    describeMissing(missing),
    leadsToGlean && `_${GLEAN_LINKS}_`,
    contents
  )
  const notes: GleanImportNote[] = []
  if (missing > 0) notes.push('items_missing')
  if (leadsToGlean) notes.push('glean_links')
  return { file: renderedPage(name, text), notes }
}

/** Brings a Glean project into Sim as a page of links to what was in it. */
export const projectPageWriter = singleFileWriter({ kind: 'project', render: renderProject })
