import { isPlainRecord } from '@sim/utils/object'
import {
  citationResults,
  parseCitationRecord,
  toCitationResult,
} from '@/lib/mothership/chat/citation-evidence'
import { compactRetrievalCitations } from '@/lib/mothership/chat/retrieval-citations'
import type { ToolCallSummary } from '@/lib/mothership/request/types'

export interface SearchChatCitation {
  id: string
  title: string
  url: string
  /** The cited document as search names it, for read_document; absent for a web page. */
  documentId?: string
}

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

/**
 * The document each citation of one tool result names, from the full result: the saved,
 * compacted evidence leaves document IDs out.
 */
function citedDocumentIds(toolName: string, raw: unknown): Map<string, string> {
  const output = parseCitationRecord(raw)
  const data = output && isPlainRecord(output.data) ? output.data : output
  const ids = new Map<string, string>()
  if (!data) return ids
  for (const item of citationResults(toolName, data)) {
    if (!isPlainRecord(item)) continue
    const { citationId, documentId } = toCitationResult(toolName, item)
    if (typeof citationId === 'string' && typeof documentId === 'string')
      ids.set(citationId, documentId)
  }
  return ids
}

type SearchChatEvidence = ReadonlyMap<string, SearchChatCitation>

/** The sources an answer may cite, by the id its source tags name them with. */
export function searchChatEvidence(
  toolCalls: Iterable<Pick<ToolCallSummary, 'name' | 'status' | 'result'>>
): SearchChatEvidence {
  const evidence = new Map<string, SearchChatCitation>()
  for (const tool of toolCalls) {
    if (tool.status !== 'success') continue
    const compact = compactRetrievalCitations(tool.name, tool.result)
    if (!isPlainRecord(compact) || !isPlainRecord(compact.data)) continue
    const results = compact.data.results
    if (!Array.isArray(results)) continue
    const documentIds = citedDocumentIds(tool.name, tool.result)
    for (const result of results) {
      if (
        evidence.size >= 50 ||
        !isPlainRecord(result) ||
        typeof result.citationId !== 'string' ||
        typeof result.citationUrl !== 'string' ||
        evidence.has(result.citationId) ||
        !URL.canParse(result.citationUrl)
      )
        continue
      const url = new URL(result.citationUrl)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue
      evidence.set(result.citationId, {
        id: result.citationId,
        title: typeof result.documentName === 'string' ? result.documentName : 'Source',
        url: url.href,
        ...(documentIds.has(result.citationId)
          ? { documentId: documentIds.get(result.citationId) }
          : {}),
      })
    }
  }
  return evidence
}

/** Resolves Assistant source tags only against successful, bounded retrieval evidence. */
export function resolveSearchChatCitations(content: string, evidence: SearchChatEvidence) {
  const citations: SearchChatCitation[] = []
  const resolved = content.replace(/<source>\s*([\s\S]*?)\s*<\/source>/g, (_tag, json: string) => {
    let source: unknown
    try {
      source = JSON.parse(json)
    } catch {
      return ''
    }
    if (!isPlainRecord(source) || typeof source.id !== 'string') return ''
    const citation = evidence.get(source.id)
    if (!citation) return ''
    let index = citations.findIndex((item) => item.id === citation.id)
    if (index === -1) {
      index = citations.length
      citations.push(citation)
    }
    return `[${index + 1}](<${citation.url.replaceAll('>', '%3E')}>)`
  })
  return { content: resolved, citations }
}
