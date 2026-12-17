import {
  blocks,
  GLEAN_LINK,
  linkTo,
  plain,
  prose,
  quoted,
  type RenderedFile,
  renderedPage,
} from '@/lib/glean/import/files/render'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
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
  SOURCES[source.toUpperCase()] ?? source.charAt(0).toUpperCase() + source.slice(1).toLowerCase()

/** What a person wrote in the project itself, line by line. */
const note = ({ title, description }: GleanProjectEntry) =>
  blocks(title && prose(title), description && quoted(description))

/** A link under the item's name, or else its address. */
function link({ title, url, source, description }: GleanProjectEntry): string {
  const address = linkTo(url)
  const name = title ?? url ?? ''
  const named = address ? `[${plain(name)}](${address})` : prose(name)
  const where = source && `(${plain(sourceName(source))})`
  const what = [named, where].filter(Boolean).join(' ')
  return `- ${[what, description && prose(description)].filter(Boolean).join(': ')}`
}

/** In Glean's order: links in a row make one list, and each note stands by itself. */
function contents(items: readonly GleanProjectEntry[]): string {
  const parts = items.map((item) => (item.isNote ? note(item) : link(item)))
  return parts.reduce((text, part, index) => {
    if (index === 0) return part
    const isSameList = !items[index].isNote && !items[index - 1].isNote
    return `${text}${isSameList ? '\n' : '\n\n'}${part}`
  }, '')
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
  const text = blocks(
    `# ${plain(name)}`,
    describeMissing(missing),
    items.some(({ url }) => url && GLEAN_LINK.test(url)) && `_${GLEAN_LINKS}_`,
    description && quoted(description),
    items.length > 0 ? contents(items) : missing === 0 && 'Nothing was in it.'
  )
  const notes: GleanImportNote[] = []
  if (missing > 0) notes.push('items_missing')
  if (GLEAN_LINK.test(text)) notes.push('glean_links')
  return { file: renderedPage(name, text), notes }
}
