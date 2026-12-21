'use client'

import { createContext, type MouseEvent, type ReactNode, useCallback, useContext } from 'react'
import { noop } from '@sim/utils/helpers'
import { truncateAtCodePoint } from '@sim/utils/string'
import type { SearchOpenSurface } from '@/lib/api/contracts/knowledge/search-activity'
import type { ViewedSearchSource } from '@/lib/api/contracts/knowledge/search-history'
import { handleExternalLinkClick } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-link'
import type { SourceTagData } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'

interface SourceHistoryContextValue {
  recordSource: (source: ViewedSearchSource) => void
  recordQuery: (query: string) => void
  recordOpen: (connectorType: string | undefined, surface: SearchOpenSurface | undefined) => void
}
/** No-ops outside an organization, whose provider (`ee/sim-search`) records Search history. */
export const SourceHistoryContext = createContext<SourceHistoryContextValue>({
  recordSource: noop,
  recordQuery: noop,
  recordOpen: noop,
})
/** Where the sources below it are opened from; none outside an organization's Search surfaces. */
const SourceOpenSurfaceContext = createContext<SearchOpenSurface | undefined>(undefined)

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
        title: source.title?.trim() ? truncateAtCodePoint(source.title.trim(), 512, '') : undefined,
        siteName: source.siteName?.trim()
          ? truncateAtCodePoint(source.siteName.trim(), 128, '')
          : undefined,
        connectorType: source.connectorType?.trim()
          ? truncateAtCodePoint(source.connectorType.trim(), 64, '')
          : undefined,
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
