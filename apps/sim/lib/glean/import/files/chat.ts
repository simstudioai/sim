import {
  blocks,
  day,
  GLEAN_LINK,
  line,
  type RenderedFile,
  renderedPage,
} from '@/lib/glean/import/files/render'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanChatCitation, GleanChatItem, GleanChatMessage } from '@/lib/glean/types'
import { parseHttpUrl } from '@/lib/sim-links/validation'

const END_UNSURE =
  "Glean shows a later change to this chat. If that was a new message, it isn't in this file."
const NO_TEXT = "(No text. Files added to a chat don't come over.)"

/** Where a line gives a link a name, also in a quote or a list. */
const LINK_NAME = /^((?:[ \t>]|[-*+][ \t]|\d+[.)][ \t])*)\[(?=[^\]]+\]:)/

/** Words as they are in a line of Markdown, whatever Markdown is in them. */
const plain = (value: string) =>
  line(value)
    .replace(/[\\`*_[\]<>]/g, '\\$&')
    .replace(/^[#+~-]/, '\\$&')

/**
 * A message in a quote, which ends whatever the message leaves open, such as a code block, and
 * keeps its headings apart from the file's own. Names of links hold for a whole file, so one that a
 * message gives is left as text, or it would lead another message's links elsewhere.
 */
const quoted = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((each) => `> ${each.replace(LINK_NAME, '$1\\[')}`.trimEnd())
    .join('\n')

function linkTo(url: string | undefined): string | undefined {
  const { href } = (url && parseHttpUrl(url)) || {}
  return href?.replaceAll('(', '%28').replaceAll(')', '%29').replaceAll('\\', '%5C')
}

/** What an answer cites, each once, as a link where there is one. */
function sources(citations: readonly GleanChatCitation[]): string {
  const entries = new Map<string, string>()
  for (const { title, url } of citations) {
    const link = linkTo(url)
    const name = title ?? link
    if (!name) continue
    const entry = link ? `- [${plain(name)}](${link})` : `- ${plain(name)}`
    const key = link ?? name
    if (!entries.has(key)) entries.set(key, entry)
  }
  return entries.size > 0 ? `Sources:\n\n${[...entries.values()].join('\n')}` : ''
}

/** What one side said before the other did, under one heading. */
function turn(messages: readonly GleanChatMessage[]): string {
  const text = messages
    .map((message) => message.text.trim())
    .filter(Boolean)
    .join('\n\n')
  if (messages[0].role === 'user') return blocks('## You', quoted(text || NO_TEXT))
  return blocks(
    '## Glean',
    text && quoted(text),
    sources(messages.flatMap(({ citations }) => citations ?? []))
  )
}

function turnsOf(messages: readonly GleanChatMessage[]): GleanChatMessage[][] {
  const turns: GleanChatMessage[][] = []
  for (const message of messages) {
    const current = turns.at(-1)
    if (current?.[0].role === message.role) current.push(message)
    else turns.push([message])
  }
  return turns
}

function daysOf({ messages, createdAt }: GleanChatItem): string {
  const times = messages.flatMap(({ ts }) => ts ?? [])
  const first = times.at(0) ?? createdAt
  if (!first) return 'Glean chat'
  const [from, to] = [day(first), day(times.at(-1) ?? first)]
  return `Glean chat, ${from === to ? from : `${from} to ${to}`}`
}

/** Turns a Glean chat into a file to read: who said what, and what each answer cites. */
export function renderChat(item: GleanChatItem): { file: RenderedFile; notes: GleanImportNote[] } {
  const text = blocks(
    `# ${plain(item.title)}`,
    daysOf(item),
    item.endUnsure && `_${END_UNSURE}_`,
    turnsOf(item.messages).map(turn).join('\n\n')
  )
  const notes: GleanImportNote[] = []
  if (item.endUnsure) notes.push('end_unsure')
  if (GLEAN_LINK.test(text)) notes.push('glean_links')
  return {
    file: renderedPage(item.title, text),
    notes,
  }
}
