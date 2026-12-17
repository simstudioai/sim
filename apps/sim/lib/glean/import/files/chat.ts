import type { Nodes } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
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

/** Words as they are in a line of Markdown, whatever Markdown is in them. */
const plain = (value: string) =>
  line(value)
    .replace(/[\\`*_[\]<>]/g, '\\$&')
    .replace(/^[#+~-]/, '\\$&')

const markdown = unified().use(remarkParse).use(remarkGfm)

/** Where a message names a link or a footnote for its other lines to use. */
function definitionsIn(node: Nodes): number[] {
  if (node.type === 'definition' || node.type === 'footnoteDefinition') {
    const start = node.position?.start.offset
    return start === undefined ? [] : [start]
  }
  return 'children' in node ? node.children.flatMap(definitionsIn) : []
}

/**
 * Such a name holds for a whole file, so it would lead another message's links elsewhere. It stays
 * as text, where it can still be read. In a code block it is text already.
 * Looked for in the quote, where a tab reaches less far, so that a line it sets in is not code.
 */
function withoutDefinitions(text: string): string {
  if (!text.includes(']:')) return text
  const starts = definitionsIn(markdown.parse(text))
  return [0, ...starts].map((start, index) => text.slice(start, starts[index])).join('\\')
}

/**
 * A message in a quote, which ends whatever the message leaves open, such as a code block, and
 * keeps its headings apart from the file's own.
 */
const quoted = (text: string) =>
  withoutDefinitions(
    text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((each) => (each ? `> ${each}` : '>'))
      .join('\n')
  )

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
    .filter((message) => message.text.trim())
    /** Without the empty lines around it. Spaces before the first word can make it code. */
    .map((message) => message.text.replace(/^\s*\n/, '').trimEnd())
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
