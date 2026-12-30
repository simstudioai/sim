'use client'

import { Plus } from '@sim/emcn/icons'
import { useParams } from 'next/navigation'
import { IntegrationTabs } from '@/app/workspace/[workspaceId]/components/integration-tabs-header'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import { SKILLS_SEARCH_PLACEHOLDER } from '@/app/workspace/[workspaceId]/skills/search-params'

/**
 * The Skills page's chrome (tab header, search and New skill) while the route loads; `page.tsx`
 * also renders it as the fallback while the page's URL state suspends.
 */
export default function SkillsLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  return (
    <ResourceChromeFallback
      title='Integrations'
      tabs={<IntegrationTabs active='skills' workspaceId={workspaceId} />}
      searchPlaceholder={SKILLS_SEARCH_PLACEHOLDER}
      actions={[{ label: 'New skill', icon: Plus }]}
      loadingLabel='Loading skills…'
    />
  )
}
