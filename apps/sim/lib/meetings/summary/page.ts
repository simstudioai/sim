import type { JSONContent } from '@tiptap/core'
import { MEETING_GIST_MAX_LENGTH } from '@/lib/meetings/constants'

/**
 * A summary is stored as a gist, which is plain text, and a body, which is Markdown. Its page is one
 * document: the gist is the first paragraph, and the body is the rest.
 */
export interface SummaryPage {
  gist: string
  body: string
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

/**
 * Text as a Markdown paragraph that reads back as exactly that text, on one line. A web address is
 * left as it is: the editor links it, and would take an escape inside it for part of the address.
 */
function plainParagraph(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?:https?:\/\/|www\.)\S+|[\\`*_{}[\]~=&<>]/g, (found) =>
      found.length > 1 ? found : (ENTITIES[found] ?? `\\${found}`)
    )
    .replace(/^(?=[#+-])|(?<=^\d+)(?=[.)](?:\s|$))/, '\\')
}

/** A summary's page as one Markdown document. */
export function summaryMarkdown({ gist, body }: SummaryPage): string {
  return [plainParagraph(gist), body].filter(Boolean).join('\n\n')
}

const isEmptyParagraph = ({ type, content }: JSONContent) =>
  type === 'paragraph' && !content?.length

/** A link the editor made by itself of an address someone typed, which reads the same without it. */
const isAutolink = ({ text, marks }: JSONContent) =>
  marks?.every(
    ({ type, attrs }) =>
      type === 'link' && ['', 'mailto:', 'http://'].some((prefix) => attrs?.href === prefix + text)
  ) ?? true

/**
 * Takes a summary's page apart. Formatting in the first paragraph would be lost from a gist, so such
 * a paragraph, or one too long to stand alone, stays in the body and the gist is empty.
 */
export function splitSummaryDoc(doc: JSONContent): { gist: string; rest: JSONContent } {
  const blocks = doc.content ?? []
  const firstText = blocks.findIndex((block) => !isEmptyParagraph(block))
  const page = firstText === -1 ? [] : blocks.slice(firstText)
  const [first, ...others] = page
  const inline = first?.type === 'paragraph' ? (first.content ?? []) : []
  const gist = inline.every((node) => node.type === 'text' && isAutolink(node))
    ? inline
        .map(({ text }) => text)
        .join('')
        .trim()
    : ''
  if (!gist || gist.length > MEETING_GIST_MAX_LENGTH)
    return { gist: '', rest: { ...doc, content: page } }
  const restStart = others.findIndex((block) => !isEmptyParagraph(block))
  return { gist, rest: { ...doc, content: restStart === -1 ? [] : others.slice(restStart) } }
}
