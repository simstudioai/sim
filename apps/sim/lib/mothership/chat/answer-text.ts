/** Cards the Chat UI renders from a JSON payload; an MCP text answer drops them. */
const CARD_TAGS = 'options|question|usage_upgrade|credential|workspace_resource'
/** A JSON string owns its escaped quotes and any tag-shaped text inside it. */
const JSON_STRING = '"(?:\\\\.|[^"\\\\\\r\\n])*"'
/** A closed card candidate; its body is removed only when it parses as a JSON payload. */
const CLOSED_CARD = new RegExp(
  `<(${CARD_TAGS})>(\\s*[[{](?:${JSON_STRING}|[^"<])*?[\\]}]\\s*)</\\1>`,
  'g'
)
/** A card the model left open, followed by the start of a JSON object with a quoted key. */
const UNCLOSED_CARD = new RegExp(
  `<(${CARD_TAGS})>(?![\\s\\S]*</\\1>)\\s*(?:\\{\\s*"|\\[\\s*[{"])[\\s\\S]*$`
)
const CLOSED_SOURCE = new RegExp(`<source>(?:${JSON_STRING}|[^"<])*</source>`, 'g')
/** Every tag whose text leaves the answer, or becomes a link, once the tag is closed. */
const REWRITTEN_TAGS = [...CARD_TAGS.split('|'), 'thinking', 'source']
const REWRITTEN_TAG = new RegExp(`<(${REWRITTEN_TAGS.join('|')})>`, 'g')

function isJsonPayload(body: string): boolean {
  try {
    const value: unknown = JSON.parse(body)
    return typeof value === 'object' && value !== null
  } catch {
    return false
  }
}

/** Keep prose only outside the outermost reasoning block, including when the read ends mid-block. */
function stripReasoning(text: string): string {
  let depth = 0
  let start = 0
  const parts: string[] = []
  for (const { index, 0: tag } of text.matchAll(/<\/?thinking>/g)) {
    if (tag === '<thinking>') {
      if (depth === 0) parts.push(text.slice(start, index))
      depth++
    } else if (depth > 0) {
      depth--
      if (depth === 0) start = index + tag.length
    }
  }
  if (depth === 0) parts.push(text.slice(start))
  return parts.join('')
}

/**
 * Removes interactive Chat cards so a text-only surface receives only the answer prose. A tag
 * pair whose body is not a JSON payload is prose that happens to look like a card, and stays.
 */
export function stripInteractiveCards(content: string): string {
  const prose = content.replace(CLOSED_CARD, (card, _tag: string, body: string) =>
    isJsonPayload(body) ? '' : card
  )
  return stripReasoning(prose).replace(UNCLOSED_CARD, '')
}

/**
 * The part of an answer still being written that later text cannot change: everything before a tag
 * that is still open, or that may be starting at the end.
 */
export function settledAnswerPrefix(content: string): string {
  /** The closed tags being read, as one: what is open inside them can still change all of them. */
  let outer = { start: 0, end: 0 }
  for (const { index, 0: opening, 1: tag } of content.matchAll(REWRITTEN_TAG)) {
    const start = index + opening.length
    const end = content.indexOf(`</${tag}>`, start)
    const inside = index < outer.end
    const body = content.slice(start, end).trim()
    /** A closing tag inside a card's own JSON string does not close it. */
    if (end === -1 || (/^[[{]/.test(body) && !isJsonPayload(body)))
      return content.slice(0, inside ? outer.start : index)
    outer = inside ? { start: outer.start, end: Math.max(outer.end, end) } : { start: index, end }
  }
  const last = content.lastIndexOf('<')
  const tail = content.slice(last)
  return last !== -1 && REWRITTEN_TAGS.some((tag) => `<${tag}>`.startsWith(tail))
    ? content.slice(0, last)
    : content
}

/** Strip complete payloads before checking for a tag cut off by the indexed text limit. */
export function searchableAnswerText(content: string): string {
  const prose = stripInteractiveCards(content).replace(CLOSED_SOURCE, ' ')
  const unfinishedSource = prose.indexOf('<source>')
  return settledAnswerPrefix(unfinishedSource < 0 ? prose : prose.slice(0, unfinishedSource))
}
