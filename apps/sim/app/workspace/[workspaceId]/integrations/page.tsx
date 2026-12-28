import { Suspense } from 'react'
import type { Metadata } from 'next'
import { IntegrationTabs } from '@/app/workspace/[workspaceId]/components/integration-tabs-header'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import { Integrations } from '@/app/workspace/[workspaceId]/integrations/integrations'

export const metadata: Metadata = {
  title: 'Integrations',
}

/**
 * Integrations page entry. `Integrations` reads URL query params via nuqs (which
 * uses `useSearchParams` internally), so it must sit under a Suspense boundary.
 * The fallback renders the real page chrome (tabs, search and Category filter) so a
 * suspend never shows a blank frame.
 */
export default async function IntegrationsPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>
}) {
  const { workspaceId } = await params

  return (
    <Suspense
      fallback={
        <ResourceChromeFallback
          title='Integrations'
          tabs={<IntegrationTabs active='integrations' workspaceId={workspaceId} />}
          searchPlaceholder='Search integrations…'
          hasFilter
          loadingLabel='Loading integrations…'
        />
      }
    >
      <Integrations />
    </Suspense>
  )
}
