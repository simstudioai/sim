'use client'

import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { useSession } from '@/lib/auth/client'
import { type ResourceScope, resourceScopeKey } from '@/lib/core/resource-scope'
import { groupResultsByDocument, resultLink } from '@/lib/knowledge/search/links'
import { useChatHandoff } from '@/app/(product)/_lib/data/chat-handoff'
import type { CommandSearch, CommandSearchRow } from '@/app/(product)/_lib/data/models/search'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { useWorkspaceKnowledgeSearch } from '@/hooks/queries/kb/knowledge'
import { useRecordSearchHistory } from '@/hooks/queries/search-history'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'
import { useSearchHistoryActions } from '@/hooks/sim-search/source-history'

const NO_FILTERS: WorkspaceSearchFilters = {}
const RESULT_LIMIT = 20

/**
 * Sim Search for the command palette: Enter submits a query, which searches every source the viewer
 * can reach and is recorded in their search history, as Home's Searches widget counts. A link opened
 * from the results is recorded too, and counts toward the integration it came from. Null without
 * member-scoped Search.
 */
export function useLiveCommandSearch(): CommandSearch | null {
  const surface = useOrganization()
  const organizationId = surface.organization.id
  const { data: session } = useSession()
  const userId = session?.user?.id ?? ''
  const queryClient = useQueryClient()
  const record = useRecordSearchHistory(organizationId, userId)
  const { recordOpen } = useSearchHistoryActions()
  const chat = useChatHandoff()
  const [query, setQuery] = useState('')
  const scope = useMemo<ResourceScope>(
    () => ({ kind: 'organization', organizationId }),
    [organizationId]
  )
  // An empty query never enables the read, so nothing searches before the first Enter.
  const { data, isPending, isFetching, isError } = useWorkspaceKnowledgeSearch(
    scope,
    query,
    NO_FILTERS,
    RESULT_LIMIT
  )
  const rows = useMemo(
    () =>
      groupResultsByDocument(data?.results ?? []).flatMap((result): CommandSearchRow[] => {
        const url = resultLink(result, scope)
        if (!url) return []
        return [
          {
            id: result.documentId,
            title: result.documentName ?? url,
            url,
            connectorType: result.connectorType ?? undefined,
          },
        ]
      }),
    [data?.results, scope]
  )
  if (!surface.searchAccess.memberScoped) return null
  return {
    query,
    status: !query ? 'idle' : isError ? 'error' : isPending && isFetching ? 'searching' : 'ready',
    rows,
    emptyLabel:
      data?.live && data.live.accounts.length === 0 ? 'No connected apps to search' : undefined,
    submit: (next) => {
      const value = next.trim()
      if (!value) return
      record.mutate({ kind: 'query', query: value })
      if (value !== query) return setQuery(value)
      void queryClient.invalidateQueries({
        queryKey: knowledgeKeys.searchQuery(resourceScopeKey(scope), value, userId),
      })
    },
    open: (row) => {
      recordOpen(row.connectorType, 'search')
      record.mutate({
        kind: 'source',
        source: {
          url: row.url,
          title: row.title,
          ...(row.connectorType ? { connectorType: row.connectorType } : {}),
        },
      })
      window.open(row.url, '_blank', 'noopener,noreferrer')
    },
    summarize: chat.available
      ? (row) =>
          chat.handOff({
            message: `Summarize "${row.title}"`,
            requestMode: 'assistant',
            assistantSearch: { documentIds: [row.id] },
          })
      : undefined,
  }
}
