'use client'

import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import { INTEGRATIONS_SEARCH_PLACEHOLDER } from '@/app/workspace/[workspaceId]/integrations/search-params'

/** Connect's header, search and Category filter while the page checks the viewer's access. */
export default function IntegrationsLoading() {
  return (
    <ResourceChromeFallback
      title='Connect'
      searchPlaceholder={INTEGRATIONS_SEARCH_PLACEHOLDER}
      hasFilter
      loadingLabel='Loading integrations…'
    />
  )
}
