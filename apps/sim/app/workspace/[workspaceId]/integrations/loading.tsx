'use client'

import { useParams } from 'next/navigation'
import { IntegrationTabs } from '@/app/workspace/[workspaceId]/components/integration-tabs-header'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import { INTEGRATIONS_SEARCH_PLACEHOLDER } from '@/app/workspace/[workspaceId]/integrations/search-params'

/**
 * The Integrations page's chrome (tab header, search and Category filter) while the route loads;
 * `page.tsx` also renders it as the fallback while the page's URL state suspends.
 */
export default function IntegrationsLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  return (
    <ResourceChromeFallback
      title='Integrations'
      tabs={<IntegrationTabs active='integrations' workspaceId={workspaceId} />}
      searchPlaceholder={INTEGRATIONS_SEARCH_PLACEHOLDER}
      hasFilter
      loadingLabel='Loading integrations…'
    />
  )
}
