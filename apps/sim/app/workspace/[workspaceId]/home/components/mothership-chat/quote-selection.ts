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

function withoutWhitespace(text: string): string {
  return text.replace(/\s+/g, '')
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

function readQuoteRole(row: Element): QuoteSelection['sourceRole'] | null {
  const role = row.getAttribute(QUOTE_ROLE_ATTRIBUTE)
  return role === 'user' || role === 'assistant' ? role : null
}

/**
 * Resolves the current text selection to a quotable excerpt of exactly one
 * transcript message, or null when there is nothing to quote.
 *
 * A drag that overshoots a message's last line reaches into the next row by
 * whitespace only, so a row counts only when it contributes visible text.
 * Every visible character of the selection must come from one row: a
 * selection that also takes text from an automated turn, a second message,
 * or anything outside `root` is not a quote.
 */
export function resolveQuoteSelection(
  selection: Selection | null,
  root: Element
): QuoteSelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null
  const range = selection.getRangeAt(0)
  const selectedText = withoutWhitespace(range.toString())

  let source: Element | null = null
  let sourceText = ''
  for (const row of root.querySelectorAll(`[${QUOTE_SOURCE_ATTRIBUTE}]`)) {
    if (!range.intersectsNode(row)) continue
    const rowText = withoutWhitespace(clipRangeToNode(range, row).toString())
    if (!rowText) continue
    source = row
    sourceText = rowText
  }
  if (!source || sourceText !== selectedText) return null

  const sourceMessageId = source.getAttribute(QUOTE_SOURCE_ATTRIBUTE)
  const sourceRole = readQuoteRole(source)
  if (!sourceMessageId || !sourceRole) return null
  return { sourceMessageId, sourceRole, text: truncateSelectionText(selection.toString().trim()) }
}
