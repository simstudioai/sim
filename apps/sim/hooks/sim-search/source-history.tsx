'use client'

import {
  createContext,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
} from 'react'
import { noop } from '@sim/utils/helpers'
import { truncateAtCodePoint } from '@sim/utils/string'
import type { SearchOpenSurface } from '@/lib/api/contracts/knowledge/search-activity'
import type { ViewedSearchSource } from '@/lib/api/contracts/knowledge/search-history'
import { isKnowledgeSourceUrl } from '@/lib/knowledge/search/source-url'
import { handleExternalLinkClick } from '@/lib/mothership/chat/source-link'
import type { SourceTagData } from '@/lib/mothership/chat/special-tags'
import { isLiveSearchProviderId } from '@/lib/sim-search/live/provider-catalog'
import { useRecordSearchOpen } from '@/hooks/queries/search-activity'
import { useRecordSearchHistory } from '@/hooks/queries/search-history'

interface SourceHistoryContextValue {
  recordSource: (source: ViewedSearchSource) => void
  recordQuery: (query: string) => void
  recordOpen: (connectorType: string | undefined, surface: SearchOpenSurface | undefined) => void
}
const SourceHistoryContext = createContext<SourceHistoryContextValue>({
  recordSource: noop,
  recordQuery: noop,
  recordOpen: noop,
})
/** Where the sources below it are opened from; none outside an organization's Search surfaces. */
const SourceOpenSurfaceContext = createContext<SearchOpenSurface | undefined>(undefined)

interface SourceHistoryProviderProps {
  organizationId?: string
  userId?: string
  children: ReactNode
}

/** A trimmed label within the history contract's `max`, or undefined when blank. */
function boundedLabel(value: string | undefined, max: number): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? truncateAtCodePoint(trimmed, max, '') : undefined
}

/**
 * Navigation is never delayed by history persistence; rendering and previews perform no writes.
 * Every source write passes here, which keeps a knowledge document and fits its labels to the
 * history contract.
 */
export function SourceHistoryProvider({
  organizationId,
  userId,
  children,
}: SourceHistoryProviderProps) {
  const { mutate } = useRecordSearchHistory(organizationId, userId)
  const { mutate: countOpen } = useRecordSearchOpen()
  const recordSource = useCallback(
    ({ url, title, siteName, connectorType }: ViewedSearchSource) => {
      if (!organizationId || !userId || url.length > 4096 || !isKnowledgeSourceUrl(url)) return
      mutate({
        kind: 'source',
        source: {
          url,
          title: boundedLabel(title, 512),
          siteName: boundedLabel(siteName, 128),
          connectorType: boundedLabel(connectorType, 64),
        },
      })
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

interface SourceOpenSurfaceProviderProps {
  surface: SearchOpenSurface
  children: ReactNode
}

/** Names the Search surface the sources below it are opened from, so each open counts there. */
export function SourceOpenSurfaceProvider({ surface, children }: SourceOpenSurfaceProviderProps) {
  return (
    <SourceOpenSurfaceContext.Provider value={surface}>
      {children}
    </SourceOpenSurfaceContext.Provider>
  )
}

export function useSearchHistoryActions() {
  return useContext(SourceHistoryContext)
}

/** Native, keyboard and middle-click navigation share the same source-open boundary. */
export function useSourceNavigation(source: SourceTagData) {
  const { recordSource, recordOpen } = useSearchHistoryActions()
  const surface = useContext(SourceOpenSurfaceContext)
  return useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.defaultPrevented || (event.button !== 0 && event.button !== 1)) return
      recordOpen(source.connectorType, surface)
      recordSource({
        url: source.url,
        title: source.title,
        siteName: source.siteName,
        connectorType: source.connectorType,
      })
      handleExternalLinkClick(event, source.url)
    },
    [
      source.url,
      source.title,
      source.siteName,
      source.connectorType,
      surface,
      recordSource,
      recordOpen,
    ]
  )
}
