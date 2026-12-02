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
/** Combined context long enough to find a passage again after its own text was edited. */
const MIN_CONTEXT_CHARS = 16
/**
 * Matching context an occurrence of the quote needs before it counts as the same passage, so a
 * comment whose text was deleted detaches instead of jumping to another copy of the same words.
 */
const MIN_MATCHING_CONTEXT_CHARS = 8
/** How far an edited passage may grow beyond its stored quote and still be the same passage. */
const EDITED_PASSAGE_SLACK_CHARS = 64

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

/**
 * The document's text as one string, blocks separated by a newline, with the segments needed to
 * map a string index back to a document position. Anchors are captured and resolved against it.
 */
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

/** An anchor for a selection, or why the selection cannot take a comment. */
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

/** A passage as document positions, `from` inclusive and `to` exclusive. */
export interface CommentRange {
  from: number
  to: number
}

/**
 * The best exact occurrence of the quote, judged by how much surrounding context still matches.
 * An occurrence with less than {@link MIN_MATCHING_CONTEXT_CHARS} of it (or all of it, for a
 * passage with less context than that) is a different passage, so it never wins. `isPerfect`
 * says whether the winner's surroundings match the stored context in full.
 */
function findExactOccurrence(
  flat: FlattenedDocument,
  anchor: FileCommentAnchor
): { index: number; isPerfect: boolean } {
  const perfect = anchor.prefix.length + anchor.suffix.length
  let best = -1
  let bestScore = Math.min(MIN_MATCHING_CONTEXT_CHARS, perfect) - 1
  for (
    let index = flat.text.indexOf(anchor.exact);
    index !== -1;
    index = flat.text.indexOf(anchor.exact, index + 1)
  ) {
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
      if (score === perfect) break
    }
  }
  return { index: best, isPerfect: best !== -1 && bestScore === perfect }
}

/**
 * Where the passage sits once its own text was edited: between its unchanged surrounding context,
 * provided what now lies between is still about the passage's length and is more than whitespace
 * (a passage deleted outright leaves only the gap). A passage that opens or closes the file has
 * context on one side only, and the file's start or end stands in for the other. `null` when the
 * context is too short to trust or no longer appears.
 */
function findEditedPassage(
  flat: FlattenedDocument,
  anchor: FileCommentAnchor
): { start: number; end: number } | null {
  const { text } = flat
  const { prefix, suffix } = anchor
  if (prefix.length + suffix.length < MIN_CONTEXT_CHARS) return null
  const starts: number[] = []
  if (!prefix) starts.push(0)
  for (
    let found = prefix ? text.indexOf(prefix) : -1;
    found !== -1;
    found = text.indexOf(prefix, found + 1)
  ) {
    starts.push(found + prefix.length)
  }
  const longest = anchor.exact.length * 2 + EDITED_PASSAGE_SLACK_CHARS
  let best: { start: number; end: number } | null = null
  for (const start of starts) {
    const end = suffix ? text.indexOf(suffix, start) : text.length
    if (end <= start || end - start > longest) continue
    if (!text.slice(start, end).trim()) continue
    const drift = Math.abs(end - start - anchor.exact.length)
    if (!best || drift < Math.abs(best.end - best.start - anchor.exact.length))
      best = { start, end }
  }
  return best
}

/**
 * The unchanged quote inside an edited passage, when it is still there: words typed right beside a
 * passage widen the gap between its surroundings, but the highlight stays on what was selected.
 */
function narrowToQuote(
  flat: FlattenedDocument,
  anchor: FileCommentAnchor,
  span: { start: number; end: number } | null
): { start: number; end: number } | null {
  if (!span) return null
  const index = flat.text.indexOf(anchor.exact, span.start)
  return index !== -1 && index + anchor.exact.length <= span.end
    ? { start: index, end: index + anchor.exact.length }
    : span
}

/**
 * Finds the anchored passage in the document, or `null` when it no longer appears. When the quote
 * occurs more than once, the occurrence whose surroundings best match the stored context wins; when
 * the quote itself was edited (a typo fixed, a word changed), the passage is found again between
 * its unchanged surroundings. That edited passage beats a copy of the old words whose surroundings
 * only partly match, since the edited one's surroundings match in full.
 */
export function resolveCommentAnchor(
  flat: FlattenedDocument,
  anchor: FileCommentAnchor
): CommentRange | null {
  if (!anchor.exact) return null
  const exact = findExactOccurrence(flat, anchor)
  const exactSpan =
    exact.index === -1 ? null : { start: exact.index, end: exact.index + anchor.exact.length }
  const span = exact.isPerfect
    ? exactSpan
    : (narrowToQuote(flat, anchor, findEditedPassage(flat, anchor)) ?? exactSpan)
  if (!span) return null
  return { from: positionOfIndex(flat, span.start), to: positionOfIndex(flat, span.end) }
}
