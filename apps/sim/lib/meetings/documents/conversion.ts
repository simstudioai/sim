import { FILE_DOC_SEED } from '@sim/realtime-protocol/file-doc'
import type { MeetingDocPart } from '@sim/realtime-protocol/rooms'
import { toWellFormed } from '@sim/utils/string'
import type * as Y from 'yjs'
import {
  blocksToMarkdown,
  markdownToYDoc,
  yDocToBlocks,
  yDocToFileMarkdown,
} from '@/lib/collab-doc/converter'
import type { MeetingDocEdit } from '@/lib/meetings/documents/store'
import { splitSummaryDoc, summaryMarkdown } from '@/lib/meetings/summary/page'
import { splitFrontmatter } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/markdown-fidelity'

/** PostgreSQL text holds neither a NUL nor half of a surrogate pair. */
const storable = (text: string) => toWellFormed(text.replaceAll('\u0000', '')).trimEnd()

/** What an open document says, as it is stored. */
export function editOf(part: MeetingDocPart, doc: Y.Doc): MeetingDocEdit {
  if (part === 'notes') return { part, content: storable(yDocToFileMarkdown(doc)) }
  const { gist, rest } = splitSummaryDoc(yDocToBlocks(doc))
  const body = gist ? blocksToMarkdown(rest) : yDocToFileMarkdown(doc)
  return { part, gist: storable(gist), body: storable(body.replace(/^\n+/, '')) }
}

/** The Markdown an edit is saved as, which the document opens from next time. */
export const markdownOf = (edit: MeetingDocEdit) =>
  edit.part === 'notes' ? edit.content : summaryMarkdown(edit)

/** What the saved text says once opened in the editor and saved as it is, which is no edit of it. */
export function uneditedMarkdown(part: MeetingDocPart, markdown: string): string {
  const { frontmatter, body } = splitFrontmatter(markdown)
  const doc = markdownToYDoc(body)
  try {
    doc.getMap(FILE_DOC_SEED.configMap).set(FILE_DOC_SEED.frontmatterKey, frontmatter)
    return markdownOf(editOf(part, doc))
  } finally {
    doc.destroy()
  }
}
