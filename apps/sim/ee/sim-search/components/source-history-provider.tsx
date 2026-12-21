'use client'

import { type ReactNode, useCallback, useMemo } from 'react'
import type { SearchOpenSurface } from '@/lib/api/contracts/knowledge/search-activity'
import type { ViewedSearchSource } from '@/lib/api/contracts/knowledge/search-history'
import { isLiveSearchProviderId } from '@/lib/knowledge/search/live-provider-catalog'
import { isKnowledgeSourceUrl } from '@/lib/knowledge/search/source-url'
import { SourceHistoryContext } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import { useRecordSearchOpen } from '@/ee/sim-search/hooks/search-activity'
import { useRecordSearchHistory } from '@/ee/sim-search/hooks/search-history'

interface SourceHistoryProviderProps {
  organizationId?: string
  userId?: string
  children: ReactNode
}

/** Navigation is never delayed by history persistence; rendering and previews perform no writes. */
export function SourceHistoryProvider({
  organizationId,
  userId,
  children,
}: SourceHistoryProviderProps) {
  const { mutate } = useRecordSearchHistory(organizationId, userId)
  const { mutate: countOpen } = useRecordSearchOpen()
  const recordSource = useCallback(
    (source: ViewedSearchSource) => {
      if (
        organizationId &&
        userId &&
        source.url.length <= 4096 &&
        isKnowledgeSourceUrl(source.url)
      ) {
        mutate({ kind: 'source', source })
      }
    },
    [organizationId, userId, mutate]
  )
  const recordQuery = useCallback(
    (query: string) => {
      if (organizationId && userId && query.trim() && query.trim().length <= 4000)
        mutate({ kind: 'query', query: query.trim() })
    },
    [organizationId, userId, mutate]
  )
  const recordOpen = useCallback(
    (connectorType: string | undefined, surface: SearchOpenSurface | undefined) => {
      if (organizationId && userId && surface && isLiveSearchProviderId(connectorType))
        countOpen({ organizationId, connectorType, surface })
    },
    [organizationId, userId, countOpen]
  )
  const value = useMemo(
    () => ({ recordSource, recordQuery, recordOpen }),
    [recordSource, recordQuery, recordOpen]
  )
  return <SourceHistoryContext.Provider value={value}>{children}</SourceHistoryContext.Provider>
}
