import { sanitizeForJsonb } from '@sim/utils/string'
import {
  blocks,
  day,
  fileStem,
  GLEAN_LINK,
  line,
  nameWith,
  type RenderedFile,
  rendered,
} from '@/lib/glean/import/files/render'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanChatCitation, GleanChatItem, GleanChatMessage } from '@/lib/glean/types'

const END_UNSURE =
  "Glean shows a later change to this chat. If that was a new message, it isn't in this file."
const NO_TEXT = "(No text. Files added to a chat don't come over.)"

const FENCE = /^([ \t]*)(`{3,}|~{3,})(.*)$/
const HEADING = /^( {0,3})(#{1,6})(?=[ \t]|$)/

const linesOf = (text: string) => text.replace(/\r\n?/g, '\n').split('\n')

/** Words in a Markdown line as they are, whatever Markdown is in them. */
const plain = (value: string) => line(value).replace(/[\\`*_[\]<>]/g, '\\$&')

/** Word for word, in a quote that nothing in it can end. */
const quoted = (text: string) =>
  linesOf(text)
    .map((each) => (each ? `> ${each}` : '>'))
    .join('\n')

/**
 * An answer as a part of the file: its headings go below the file's own, and a code block it left
 * open is closed, which would otherwise take in the rest of the chat.
 */
function nested(text: string): string {
  let open: { indent: string; fence: string } | undefined
  const lines = linesOf(text).map((each) => {
    const [, indent = '', fence, rest = ''] = FENCE.exec(each) ?? []
    if (open) {
      const closes = fence?.startsWith(open.fence) && rest.trim() === ''
      if (closes) open = undefined
      return each
    }
    if (fence && !(fence.startsWith('`') && rest.includes('`'))) {
      open = { indent, fence }
      return each
    }
    return each.replace(
      HEADING,
      (_, space, marks) => `${space}${'#'.repeat(Math.min(marks.length + 2, 6))}`
    )
  })
  return [...lines, ...(open ? [open.indent + open.fence] : [])].join('\n')
}

function linkTo(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return undefined
  const { protocol, href } = new URL(url)
  if (protocol !== 'https:' && protocol !== 'http:') return undefined
  return href.replaceAll('(', '%28').replaceAll(')', '%29')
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
    nested(text),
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
    ...turnsOf(item.messages).map(turn)
  )
  const notes: GleanImportNote[] = []
  if (item.endUnsure) notes.push('end_unsure')
  if (GLEAN_LINK.test(text)) notes.push('glean_links')
  return {
    file: rendered(
      nameWith(fileStem(item.title), '.md'),
      'text/markdown',
      `${sanitizeForJsonb(text)}\n`
    ),
    notes,
  }
}
