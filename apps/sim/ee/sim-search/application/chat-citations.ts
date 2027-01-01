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
