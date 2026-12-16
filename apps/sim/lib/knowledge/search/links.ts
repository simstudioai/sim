import type { WorkspaceKnowledgeSearchResult } from '@/lib/api/contracts/knowledge'
import type { ResourceScope } from '@/lib/core/resource-scope'
import { knowledgeDocumentUrl } from '@/lib/knowledge/search/source-url'
import { isHttpUrl } from '@/lib/mothership/chat/special-tags'

/**
 * One card per document, keeping the best-ranked chunk of each: the list is
 * already in rank order, so the first chunk seen for a document is its best.
 */
export function groupResultsByDocument(
  results: readonly WorkspaceKnowledgeSearchResult[]
): WorkspaceKnowledgeSearchResult[] {
  const seen = new Set<string>()
  const grouped: WorkspaceKnowledgeSearchResult[] = []
  for (const result of results) {
    if (seen.has(result.documentId)) continue
    seen.add(result.documentId)
    grouped.push(result)
  }
  return grouped
}

/**
 * Where a result opens: its source's own HTTP(S) page, else the canonical document in Sim, which
 * only a workspace's knowledge base has; an organization's search index has no document page, so
 * such a result has no link. Kept apart from the source card's display names, which read the
 * connector registry, so a caller that needs only the link stays light.
 */
export function resultLink(
  result: WorkspaceKnowledgeSearchResult,
  scope: ResourceScope
): string | undefined {
  return isHttpUrl(result.sourceUrl)
    ? result.sourceUrl
    : knowledgeDocumentUrl(scope, result.knowledgeBaseId, result.documentId)
}
