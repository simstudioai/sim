'use client'

import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'

/** Connect's header, search and Category filter while the page checks the viewer's access. */
export default function IntegrationsLoading() {
  return (
    <ResourceChromeFallback
      title='Connect'
      searchPlaceholder='Search integrations…'
      hasFilter
      loadingLabel='Loading integrations…'
    />
  )
}
