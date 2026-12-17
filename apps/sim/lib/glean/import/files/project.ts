import {
  blocks,
  escaped,
  GLEAN_LINK,
  line,
  linkTo,
  plain,
  quoted,
  type RenderedFile,
  renderedPage,
} from '@/lib/glean/import/files/render'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanProjectEntry, GleanProjectItem } from '@/lib/glean/types'

const ADDRESS = /(https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]])/i

/** Words on one line, with the addresses in them as links, which escaping would lead elsewhere. */
const prose = (value: string) =>
  line(value)
    .split(ADDRESS)
    .map((part, index) => {
      const link = index % 2 === 1 && linkTo(part)
      return link ? `[${escaped(part)}](${link})` : index === 0 ? plain(part) : escaped(part)
    })
    .join('')

/** One thing in the project, under its name or else its address. A note of text can have neither. */
function entryLine({ title, url, description }: GleanProjectEntry): string {
  const link = linkTo(url)
  const name = title ?? url ?? ''
  const named = link ? `[${plain(name)}](${link})` : prose(name)
  return `- ${[named, description && prose(description)].filter(Boolean).join(': ')}`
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
    description && quoted(description),
    items.length > 0 ? items.map(entryLine).join('\n') : missing === 0 && 'Nothing was in it.'
  )
  const notes: GleanImportNote[] = []
  if (missing > 0) notes.push('items_missing')
  if (GLEAN_LINK.test(text)) notes.push('glean_links')
  return { file: renderedPage(name, text), notes }
}
