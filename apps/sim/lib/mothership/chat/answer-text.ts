/** Cards the Chat UI renders from a JSON payload; text-only readers drop them. */
const CARD_TAGS = 'options|question|usage_upgrade|credential|workspace_resource'
/** A JSON string owns its escaped quotes and any tag-shaped text inside it. */
const JSON_STRING = '"(?:\\\\.|[^"\\\\\\r\\n])*"'
/** The start of a JSON object with a quoted key, or of an array of objects or strings. */
const JSON_START = '\\s*(?:\\{\\s*"|\\[\\s*[{"])'
/** A closed card candidate; its body is removed only when it parses as a JSON payload. */
const CLOSED_CARD = new RegExp(
  `<(${CARD_TAGS})>(\\s*[[{](?:${JSON_STRING}|[^"<])*?[\\]}]\\s*)</\\1>`,
  'g'
)
/** A card the model left open after its payload began. */
const UNCLOSED_CARD = new RegExp(`<(${CARD_TAGS})>(?![\\s\\S]*</\\1>)${JSON_START}[\\s\\S]*$`)
/** A closed card with a broken payload, which the transcript drops too. */
const BROKEN_CARD = new RegExp(`<(${CARD_TAGS})>${JSON_START}[\\s\\S]*?</\\1>`, 'g')
const THINKING = /<thinking>[\s\S]*?<\/thinking>/g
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

/**
 * Removes interactive Chat cards so a text-only surface receives only the answer prose. A tag
 * pair whose body is not a JSON payload is prose that happens to look like a card, and stays.
 */
export function stripInteractiveCards(content: string): string {
  return content
    .replace(CLOSED_CARD, (card, _tag: string, body: string) => (isJsonPayload(body) ? '' : card))
    .replace(THINKING, '')
    .replace(UNCLOSED_CARD, '')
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

/** Reasoning or a citation payload that a partial read cut off before its closing tag. */
const UNCLOSED_HIDDEN = /<thinking>[\s\S]*$|<source>\s*(?:[[{][\s\S]*)?$/
/** Citations, and errors the transcript draws as a card. */
const SOURCE_OR_ERROR = /<(source|mothership-error)>[\s\S]*?<\/\1>/g

/**
 * An answer on one line as its reader sees it: no interactive cards, reasoning, citation tags or
 * runs of whitespace. `content` was read up to `readLimit` characters. An unclosed reasoning or
 * source tag is literal text in a whole message; at the limit, what follows it may be hidden.
 */
export function readableAnswerText(content: string, readLimit: number): string {
  const text = stripInteractiveCards(content).replace(BROKEN_CARD, '').replace(SOURCE_OR_ERROR, '')
  return (content.length < readLimit ? text : text.replace(UNCLOSED_HIDDEN, ''))
    .replace(/\s+/g, ' ')
    .trim()
}
