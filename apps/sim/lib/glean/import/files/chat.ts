import {
  blocks,
  day,
  linkTo,
  plain,
  quoted,
  type RenderedFile,
  renderedPage,
} from '@/lib/glean/import/files/render'
import { singleFileWriter } from '@/lib/glean/import/files/single-file-writer'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import { linksToGlean } from '@/lib/glean/links'
import type { GleanChatCitation, GleanChatItem, GleanChatMessage } from '@/lib/glean/types'

const MISSING: GleanImportNote = 'messages_missing'

const END_UNSURE =
  "Glean shows a later change to this chat. If that was a new message, it isn't in this file."
const START_MISSING =
  "This chat starts with an answer. If you asked something first, Glean didn't give it to Sim."
const UNFINISHED =
  "Glean doesn't show this chat as finished. An answer may be missing or cut off in this file."
const LEFT_OUT = "Something here, such as a visual, didn't come over. It's in Glean."
const NO_TEXT = "(No text. Files added to a chat don't come over.)"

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

/** Messages in a row that have the same value. */
function runsOf(
  messages: readonly GleanChatMessage[],
  value: (message: GleanChatMessage) => unknown
): GleanChatMessage[][] {
  const runs: GleanChatMessage[][] = []
  for (const message of messages) {
    const current = runs.at(-1)
    if (current && value(current[0]) === value(message)) current.push(message)
    else runs.push([message])
  }
  return runs
}

/** Messages as one quote, or the line that stands for what was left out, which is not a quote. */
function said(messages: readonly GleanChatMessage[]): string {
  if (messages[0].leftOut) return `_${LEFT_OUT}_`
  const text = messages
    .filter((message) => message.text.trim())
    /** Without the empty lines around it. Spaces before the first word can make it code. */
    .map((message) => message.text.replace(/^\s*\n/, '').trimEnd())
    .join('\n\n')
  return text && quoted(text)
}

/** What one side said before the other did, under one heading. */
function turn(messages: readonly GleanChatMessage[]): string {
  const text = blocks(...runsOf(messages, ({ leftOut }) => leftOut).map(said))
  if (messages[0].role === 'user') return blocks('## You', text || quoted(NO_TEXT))
  return blocks('## Glean', text, sources(messages.flatMap(({ citations }) => citations ?? [])))
}

function daysOf({ messages, createdAt }: GleanChatItem): string {
  const times = messages.flatMap(({ ts }) => ts ?? [])
  const first = messages.at(0)?.ts ?? createdAt ?? times.at(0)
  if (!first) return 'Glean chat'
  const [from, to] = [day(first), day(times.at(-1) ?? first)]
  return `Glean chat, ${from === to ? from : `${from} to ${to}`}`
}

/** Turns a Glean chat into a file to read: who said what, and what each answer cites. */
export function renderChat(item: GleanChatItem): { file: RenderedFile; notes: GleanImportNote[] } {
  const text = blocks(
    `# ${plain(item.title)}`,
    daysOf(item),
    item.startMissing && `_${START_MISSING}_`,
    item.unfinished && `_${UNFINISHED}_`,
    item.endUnsure && `_${END_UNSURE}_`,
    ...runsOf(item.messages, ({ role }) => role).map(turn)
  )
  const notes: GleanImportNote[] = []
  if (item.endUnsure) notes.push('end_unsure')
  if (item.startMissing || item.unfinished) notes.push(MISSING)
  if (linksToGlean(text)) notes.push('glean_links')
  return {
    file: renderedPage(item.title, text),
    notes,
  }
}

/** Brings an Assistant chat into Sim as a file to read. It never makes a Sim chat. */
export const chatFileWriter = singleFileWriter({
  kind: 'chat',
  render: renderChat,
  /** What Sim has of a whole chat is worth more than what Glean later gives of only some of it. */
  keeps: (prior, notes) => !prior.notes.includes(MISSING) && notes.includes(MISSING),
})
