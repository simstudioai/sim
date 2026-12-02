import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { FileCommentAnchor } from '@/lib/api/contracts/workspace-file-comments'
import {
  FILE_COMMENT_ANCHOR_CONTEXT_CHARS,
  FILE_COMMENT_QUOTE_MAX_CHARS,
} from '@/lib/workspace-files/comments/format'

/** Stands in for one position of an inline atom (an image, a mention chip). */
const ATOM_CHAR = '￼'
/** Separates textblocks in the flattened text, so a passage can span paragraphs. */
const BLOCK_SEPARATOR = '\n'
/** Occurrences of a quote examined when choosing among repeats; enough for any real document. */
const MAX_CANDIDATES = 200

interface BlockSegment {
  /** Index of the block's first character in the flattened text. */
  textStart: number
  /** Document position of the block's first content position. */
  docStart: number
  length: number
}

/**
 * The document as plain text, one line per textblock, with the table that maps a character back to
 * its document position. Comment anchors are stored and matched against this text.
 */
export interface FlattenedDocument {
  text: string
  segments: BlockSegment[]
}

export function flattenDocument(doc: ProseMirrorNode): FlattenedDocument {
  let text = ''
  const segments: BlockSegment[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    if (segments.length > 0) text += BLOCK_SEPARATOR
    const textStart = text.length
    node.forEach((child) => {
      text += child.isText && child.text ? child.text : ATOM_CHAR.repeat(child.nodeSize)
    })
    segments.push({ textStart, docStart: pos + 1, length: node.content.size })
    return false
  })
  return { text, segments }
}

/** The flattened index of a document position, clamped to the nearest textblock. */
function indexOfPosition(flat: FlattenedDocument, pos: number): number {
  let previous: BlockSegment | undefined
  for (const segment of flat.segments) {
    if (pos < segment.docStart) return previous ? previous.textStart + previous.length : 0
    if (pos <= segment.docStart + segment.length)
      return segment.textStart + (pos - segment.docStart)
    previous = segment
  }
  return flat.text.length
}

/** The document position of a flattened index; a separator maps to the start of the next block. */
function positionOfIndex(flat: FlattenedDocument, index: number): number {
  for (const segment of flat.segments) {
    if (index <= segment.textStart + segment.length) {
      return segment.docStart + Math.max(0, index - segment.textStart)
    }
  }
  const last = flat.segments.at(-1)
  return last ? last.docStart + last.length : 0
}

export type CaptureAnchorResult =
  | { status: 'ok'; anchor: FileCommentAnchor }
  | { status: 'empty' }
  | { status: 'too_long' }

/** Describes the selected range as a quote plus the text on either side of it. */
export function captureCommentAnchor(
  doc: ProseMirrorNode,
  from: number,
  to: number
): CaptureAnchorResult {
  const flat = flattenDocument(doc)
  const start = indexOfPosition(flat, from)
  const end = indexOfPosition(flat, to)
  const exact = flat.text.slice(start, end)
  if (exact.trim().length === 0) return { status: 'empty' }
  if (exact.length > FILE_COMMENT_QUOTE_MAX_CHARS) return { status: 'too_long' }
  return {
    status: 'ok',
    anchor: {
      exact,
      prefix: flat.text.slice(Math.max(0, start - FILE_COMMENT_ANCHOR_CONTEXT_CHARS), start),
      suffix: flat.text.slice(end, end + FILE_COMMENT_ANCHOR_CONTEXT_CHARS),
    },
  }
}

function commonSuffixLength(a: string, b: string): number {
  let length = 0
  while (
    length < a.length &&
    length < b.length &&
    a[a.length - 1 - length] === b[b.length - 1 - length]
  ) {
    length++
  }
  return length
}

function commonPrefixLength(a: string, b: string): number {
  let length = 0
  while (length < a.length && length < b.length && a[length] === b[length]) length++
  return length
}

export interface CommentRange {
  from: number
  to: number
}

/**
 * Finds the anchored passage in the document, or `null` when it no longer appears. When the quote
 * occurs more than once, the occurrence whose surroundings best match the stored context wins.
 */
export function resolveCommentAnchor(
  flat: FlattenedDocument,
  anchor: FileCommentAnchor
): CommentRange | null {
  if (!anchor.exact) return null
  let best = -1
  let bestScore = -1
  let index = flat.text.indexOf(anchor.exact)
  for (let seen = 0; index !== -1 && seen < MAX_CANDIDATES; seen++) {
    const before = flat.text.slice(Math.max(0, index - anchor.prefix.length), index)
    const after = flat.text.slice(
      index + anchor.exact.length,
      index + anchor.exact.length + anchor.suffix.length
    )
    const score =
      commonSuffixLength(before, anchor.prefix) + commonPrefixLength(after, anchor.suffix)
    if (score > bestScore) {
      best = index
      bestScore = score
    }
    index = flat.text.indexOf(anchor.exact, index + 1)
  }
  if (best === -1) return null
  return {
    from: positionOfIndex(flat, best),
    to: positionOfIndex(flat, best + anchor.exact.length),
  }
}
