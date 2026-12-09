import { truncateSelectionText } from '@/lib/mothership/chat/selection-context'
import type { ChatQuoteContext } from '@/stores/panel'

/** Marks a transcript row whose text can be quoted, naming the message it renders. */
const QUOTE_SOURCE_ATTRIBUTE = 'data-quote-source'

/** Names the role of the message a quotable row renders: `user` or `assistant`. */
const QUOTE_ROLE_ATTRIBUTE = 'data-quote-role'

export type QuoteSelection = Pick<ChatQuoteContext, 'sourceMessageId' | 'sourceRole' | 'text'>

/** Attributes that make a transcript row quotable as the message it renders. */
export function quoteSourceAttributes(message: {
  id: string
  role: QuoteSelection['sourceRole']
}): Record<string, string> {
  return { [QUOTE_SOURCE_ATTRIBUTE]: message.id, [QUOTE_ROLE_ATTRIBUTE]: message.role }
}

interface ResolvedQuote {
  quote: QuoteSelection
  /** The quoted text alone, without whatever the selection ran on into, to place the Reply chip by. */
  range: Range
}

function withoutWhitespace(text: string): string {
  return text.replace(/\s+/g, '')
}

function visibleLength(range: Range): number {
  return withoutWhitespace(range.toString()).length
}

function clipRangeToNode(range: Range, node: Node): Range {
  const clipped = range.cloneRange()
  clipped.selectNodeContents(node)
  if (range.compareBoundaryPoints(Range.START_TO_START, clipped) > 0) {
    clipped.setStart(range.startContainer, range.startOffset)
  }
  if (range.compareBoundaryPoints(Range.END_TO_END, clipped) < 0) {
    clipped.setEnd(range.endContainer, range.endOffset)
  }
  return clipped
}

/** Narrows a range inside `container` to run from its first visible character to its last. */
function trimToVisibleText(range: Range, container: Element): Range {
  const trimmed = range.cloneRange()
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  let started = false
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text) || !range.intersectsNode(node)) continue
    const from = node === range.startContainer ? range.startOffset : 0
    const to = node === range.endContainer ? range.endOffset : node.length
    const selected = node.data.slice(from, to)
    const firstVisible = selected.search(/\S/)
    if (firstVisible < 0) continue
    if (!started) {
      trimmed.setStart(node, from + firstVisible)
      started = true
    }
    trimmed.setEnd(node, from + selected.trimEnd().length)
  }
  return trimmed
}

/** Cuts `count` visible characters, and the whitespace around them, off one end of `text`. */
function dropVisibleCharacters(text: string, count: number, fromEnd: boolean): string {
  let remaining = count
  if (fromEnd) {
    let end = text.length
    while (remaining > 0 && end > 0) {
      end--
      if (!/\s/.test(text[end])) remaining--
    }
    return text.slice(0, end).trimEnd()
  }
  let start = 0
  while (remaining > 0 && start < text.length) {
    if (!/\s/.test(text[start])) remaining--
    start++
  }
  return text.slice(start).trimStart()
}

/**
 * The quoted text, read from the selection because it keeps the breaks between
 * blocks that the source range's raw text runs together. A browser that also
 * serializes unselectable text adds the ignored element's on the side of the
 * source it lies on; when the selection holds exactly the source's visible
 * characters plus the ignored element's, those are cut off again.
 */
function readQuoteText(
  selection: Selection,
  source: Element,
  sourceLength: number,
  ignore: Element | null | undefined,
  ignoredLength: number
): string {
  const text = selection.toString().trim()
  if (!ignore || !ignoredLength) return text
  if (withoutWhitespace(text).length !== sourceLength + ignoredLength) return text
  const ignoreFollows = Boolean(
    source.compareDocumentPosition(ignore) & Node.DOCUMENT_POSITION_FOLLOWING
  )
  return dropVisibleCharacters(text, ignoredLength, ignoreFollows)
}

function readQuoteRole(row: Element): QuoteSelection['sourceRole'] | null {
  const role = row.getAttribute(QUOTE_ROLE_ATTRIBUTE)
  return role === 'user' || role === 'assistant' ? role : null
}

/**
 * Resolves the current text selection to a quotable excerpt of exactly one
 * transcript message, or null when there is nothing to quote.
 *
 * A drag that overshoots a message's last line, or a triple-click that selects
 * to the start of whatever follows the paragraph, runs on by whitespace only,
 * so a row counts only when it contributes visible text. Every visible
 * character of the selection must come from one row: a selection that also
 * takes text from an automated turn, a second message, or anything outside
 * `root` is not a quote. Text inside `ignore` never counts, so the Reply chip,
 * which sits among the rows, cannot turn the selection it offers to quote into
 * one that is no longer a quote.
 */
export function resolveQuoteSelection(
  selection: Selection | null,
  root: Element,
  ignore?: Element | null
): ResolvedQuote | null {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null
  const range = selection.getRangeAt(0)
  const ignoredLength =
    ignore && range.intersectsNode(ignore) ? visibleLength(clipRangeToNode(range, ignore)) : 0
  const selectedLength = visibleLength(range) - ignoredLength

  let source: Element | null = null
  let sourceRange: Range | null = null
  let sourceLength = 0
  for (const row of root.querySelectorAll(`[${QUOTE_SOURCE_ATTRIBUTE}]`)) {
    if (!range.intersectsNode(row)) continue
    const clipped = clipRangeToNode(range, row)
    const length = visibleLength(clipped)
    if (!length) continue
    if (source) return null
    source = row
    sourceRange = clipped
    sourceLength = length
  }
  if (!source || !sourceRange || sourceLength !== selectedLength) return null

  const sourceMessageId = source.getAttribute(QUOTE_SOURCE_ATTRIBUTE)
  const sourceRole = readQuoteRole(source)
  if (!sourceMessageId || !sourceRole) return null
  return {
    quote: {
      sourceMessageId,
      sourceRole,
      text: truncateSelectionText(
        readQuoteText(selection, source, sourceLength, ignore, ignoredLength)
      ),
    },
    range: trimToVisibleText(sourceRange, source),
  }
}
