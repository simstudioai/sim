import type { ComposerMark } from '@sim/emcn-platform/composer-input'

/** How a template or text names an integration: `Send to [Workday](sim:integration/workday)` (L477). */
const INTEGRATION_LINK = /\[([^\]\n]+)\]\(sim:integration\/([\w-]+)\)/g
/**
 * What stands in the field for a link's markup, before its name: one character, which the tag's
 * icon covers as it covers an @ tag's trigger. Nothing types it, so it never reads as a mention.
 */
const SLOT = '＠'

export interface IntegrationLink {
  name: string
  providerId: string
}

interface ShownLinks {
  /** The draft with each link shown as its slot and name. */
  text: string
  links: IntegrationLink[]
  /** Where each link sits in `text`, tagged with the integration's own mark. */
  marks: ComposerMark[]
}

/** The text the field shows for a draft: every integration link becomes a tag. */
export function showLinks(draft: string): ShownLinks {
  const links: IntegrationLink[] = []
  const marks: ComposerMark[] = []
  let text = ''
  let cursor = 0
  for (const match of draft.matchAll(INTEGRATION_LINK)) {
    const [markup, name, providerId] = match
    text += draft.slice(cursor, match.index)
    marks.push({ start: text.length, end: text.length + 1 + name.length, icon: 'I070', providerId })
    links.push({ name, providerId })
    text += SLOT + name
    cursor = match.index + markup.length
  }
  return { text: text + draft.slice(cursor), links, marks }
}

/**
 * The draft behind the field's text: each slot still followed by a known link's name becomes that
 * link's markup again, so sending and storage keep the Markdown link. `links` lists the field's
 * links in order, then any it recently lost, which an undo may bring back.
 */
export function hideLinks(text: string, links: readonly IntegrationLink[]): string {
  const used = new Set<number>()
  let draft = ''
  let cursor = 0
  for (let at = text.indexOf(SLOT); at !== -1; at = text.indexOf(SLOT, at + 1)) {
    // The longest name that follows wins, so `Slack Bot` is never read as `Slack`.
    let index = -1
    links.forEach((link, position) => {
      if (used.has(position) || !text.startsWith(link.name, at + 1)) return
      if (index === -1 || link.name.length > links[index].name.length) index = position
    })
    if (index === -1) continue
    used.add(index)
    const { name, providerId } = links[index]
    draft += `${text.slice(cursor, at)}[${name}](sim:integration/${providerId})`
    cursor = at + 1 + name.length
  }
  return draft + text.slice(cursor)
}
