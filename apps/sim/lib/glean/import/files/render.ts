import {
  compareStrings,
  sanitizeForJsonb,
  toWellFormed,
  truncateAtCodePoint,
} from '@sim/utils/string'
import type { Nodes } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanArtifactComment, GleanArtifactItem } from '@/lib/glean/types'
import { parseHttpUrl } from '@/lib/sim-links/validation'

/** A Glean document as the file it becomes in Sim. */
export interface RenderedFile {
  name: string
  contentType: string
  bytes: Buffer
}

export interface RenderedArtifact {
  file: RenderedFile
  /** Its comments, where the file is Glean's own and nothing can be added to it. */
  comments: RenderedFile | null
  notes: GleanImportNote[]
}

const NAME_MAX_LENGTH = 180
/** Types whose look is lost when Glean has no file of them to give. */
const LAID_OUT_TYPES: ReadonlySet<string> = new Set(['slide', 'spreadsheet'])
export const GLEAN_LINK = /https?:\/\/[^\s/"'<>)]*\bglean\.com\//i

/** A title as a file's name: without what a path or a file system would take to mean something. */
export function fileStem(title: string): string {
  const cleaned = toWellFormed(title)
    .replace(/[\p{Cc}\\/:*?"<>|]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
  return truncateAtCodePoint(cleaned, NAME_MAX_LENGTH, '').trim() || 'Untitled'
}

function extensionOf(fileName: string): string {
  return /\.[a-z0-9]{1,10}$/i.exec(fileName)?.[0] ?? ''
}

function nameWith(stem: string, extension: string): string {
  return stem.toLowerCase().endsWith(extension.toLowerCase()) ? stem : `${stem}${extension}`
}

export function rendered(
  name: string,
  contentType: string,
  content: Uint8Array | string
): RenderedFile {
  const bytes =
    typeof content === 'string'
      ? Buffer.from(content, 'utf8')
      : Buffer.from(content.buffer, content.byteOffset, content.byteLength)
  return { name, contentType, bytes }
}

/** A value on one line, so that nothing in it can start a section of the file. */
export const line = (value: string) => value.replace(/\s+/g, ' ').trim()

/** Words as they are, inside a line of Markdown that has begun. */
const escaped = (value: string) => value.replace(/[\\`*_[\]<>]/g, '\\$&')

/** Nothing that starts a line starts a heading or a list. */
const asLine = (text: string) => text.replace(/^(\d{0,9})([#+~.)-])/, '$1\\$2')

/** Words as they are, as a whole line of Markdown. */
export const plain = (value: string) => asLine(escaped(line(value)))

const markdown = unified().use(remarkParse).use(remarkGfm)

const nodesIn = (node: Nodes): Nodes[] => [
  node,
  ...('children' in node ? node.children.flatMap(nodesIn) : []),
]

/** Where a text names a link or a footnote for its other lines to use. */
const definitionsIn = (root: Nodes): number[] =>
  nodesIn(root)
    .filter(({ type }) => type === 'definition' || type === 'footnoteDefinition')
    .flatMap(({ position }) => position?.start.offset ?? [])

/**
 * Such a name holds for a whole file, so it would lead another text's links elsewhere. It stays
 * as text, where it can still be read. In a code block it is text already.
 * Looked for in the quote, where a tab reaches less far, so that a line it sets in is not code.
 */
function withoutDefinitions(text: string): string {
  if (!text.includes(']:')) return text
  const starts = definitionsIn(markdown.parse(text))
  return [0, ...starts].map((start, index) => text.slice(start, starts[index])).join('\\')
}

/**
 * Text in a quote, which ends whatever the text leaves open, such as a code block, and
 * keeps its headings apart from the file's own.
 */
export const quoted = (text: string) =>
  withoutDefinitions(
    text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((each) => (each ? `> ${each}` : '>'))
      .join('\n')
  )

/** An address as the target of a Markdown link; undefined for one that is not a web page's. */
export function linkTo(url: string | undefined): string | undefined {
  const { href } = (url && parseHttpUrl(url)) || {}
  return href?.replaceAll('(', '%28').replaceAll(')', '%29').replaceAll('\\', '%5C')
}

/** Words as `plain` gives them, but with their links, which would lead elsewhere once escaped. */
export function prose(value: string): string {
  const text = line(value)
  const parts: string[] = []
  let end = 0
  for (const node of nodesIn(markdown.parse(text))) {
    const link = node.type === 'link' && linkTo(node.url)
    const start = node.position?.start.offset
    const stop = node.position?.end.offset
    if (!link || start === undefined || stop === undefined) continue
    const label = 'children' in node ? node.children : []
    const name = text.slice(
      label.at(0)?.position?.start.offset ?? start,
      label.at(-1)?.position?.end.offset ?? stop
    )
    parts.push(escaped(text.slice(end, start)), `[${escaped(name)}](${link})`)
    end = stop
  }
  return asLine([...parts, escaped(text.slice(end))].join(''))
}

export type Part = string | false | null | undefined

/** Blocks with an empty line between them, without those that say nothing. */
export const blocks = (...parts: Part[]) => parts.filter(Boolean).join('\n\n')

/** A page Sim writes itself, as the file of that title. */
export function renderedPage(title: string, text: string): RenderedFile {
  const name = nameWith(fileStem(title), '.md')
  return rendered(name, 'text/markdown', `${sanitizeForJsonb(text)}\n`)
}

export function day(date: Date): string {
  return date.toISOString().slice(0, 10)
}

const at = ({ createdAt }: GleanArtifactComment) => createdAt?.getTime() ?? 0

/** Threads in the order they were opened, and each in the order it was written. */
function inThreadOrder(comments: readonly GleanArtifactComment[]): GleanArtifactComment[][] {
  const threads = new Map<string, GleanArtifactComment[]>()
  for (const comment of comments) {
    const thread = threads.get(comment.threadId)
    if (thread) thread.push(comment)
    else threads.set(comment.threadId, [comment])
  }
  for (const thread of threads.values()) thread.sort((a, b) => at(a) - at(b))
  return [...threads.entries()]
    .sort(([aId, [a]], [bId, [b]]) => at(a) - at(b) || compareStrings(aId, bId))
    .map(([, thread]) => thread)
}

function commentsSection(comments: readonly GleanArtifactComment[]): string {
  const threads = inThreadOrder(comments).map((thread) =>
    thread
      .map(({ author, createdAt, text }, index) => {
        const who = `**${author}**${createdAt ? `, ${day(createdAt)}` : ''}`
        const indent = index === 0 ? '' : '  '
        const lines = text.trim().split('\n').join(`\n${indent}  `)
        return `${indent}- ${who}: ${lines}`
      })
      .join('\n')
  )
  return `## Comments from Glean\n\n${threads.join('\n')}\n`
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Before `</body>`, where the document has one, so that what is added is still part of the page. */
function appendToHtml(html: string, addition: string): string {
  const end = html.toLowerCase().lastIndexOf('</body>')
  return end === -1 ? `${html}\n${addition}` : `${html.slice(0, end)}${addition}${html.slice(end)}`
}

function htmlComments(comments: readonly GleanArtifactComment[]): string {
  const threads = inThreadOrder(comments).map(
    (thread) =>
      `<li>${thread
        .map(
          ({ author, createdAt, text }) =>
            `<p><strong>${escapeHtml(author)}</strong>${createdAt ? `, ${day(createdAt)}` : ''}: ${escapeHtml(text.trim())}</p>`
        )
        .join('')}</li>`
  )
  return `<section><h2>Comments from Glean</h2><ul>${threads.join('')}</ul></section>\n`
}

/** Turns a Glean document into a file: Glean's own where it gave one, otherwise its text. */
export function renderArtifact(item: GleanArtifactItem): RenderedArtifact {
  const stem = fileStem(item.title)
  const comments = item.comments ?? []
  const notes: GleanImportNote[] = item.comments === undefined ? ['comments_missing'] : []
  const owner = item.ownedByCaller ? undefined : (item.owner?.name ?? item.owner?.email)

  if (item.file) {
    const named = owner ? `${stem} (${fileStem(owner)})` : stem
    return {
      file: rendered(
        nameWith(named, extensionOf(item.file.fileName)),
        item.file.mimeType,
        item.file.bytes
      ),
      comments:
        comments.length === 0
          ? null
          : rendered(`${named} - comments.md`, 'text/markdown', commentsSection(comments)),
      notes,
    }
  }

  const body = sanitizeForJsonb(item.body ?? '')
  if (LAID_OUT_TYPES.has(item.artifactType)) notes.push('layout_lost')
  if (GLEAN_LINK.test(body)) notes.push('glean_links')
  if (item.artifactType === 'html') {
    const credit = owner ? `<p>Shared in Glean by ${escapeHtml(owner)}</p>\n` : ''
    const added = credit + (comments.length > 0 ? htmlComments(comments) : '')
    return {
      file: rendered(
        nameWith(stem, '.html'),
        'text/html',
        added ? appendToHtml(body, added) : body
      ),
      comments: null,
      notes,
    }
  }
  const parts = [
    owner && `_Shared in Glean by ${owner}_`,
    body.trimEnd(),
    comments.length > 0 && commentsSection(comments).trimEnd(),
  ].filter(Boolean)
  return {
    file: rendered(nameWith(stem, '.md'), 'text/markdown', `${parts.join('\n\n')}\n`),
    comments: null,
    notes,
  }
}

/** The name of the copy that holds Glean's newer version of an edited file. */
export function copyName(name: string): string {
  const extension = extensionOf(name)
  return `${extension ? name.slice(0, -extension.length) : name} (from Glean)${extension}`
}
