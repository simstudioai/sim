'use client'

import { ChipLink } from '@sim/emcn'
import { ResourceHeader } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'

interface IntegrationTabsProps {
  active: 'integrations' | 'skills'
  workspaceId: string
}

/** The Integrations and Skills views as link tabs, since each is its own route. */
export function IntegrationTabs({ active, workspaceId }: IntegrationTabsProps) {
  return (
    <nav aria-label='Integrations view' className='flex min-w-0 items-center gap-0.5'>
      <ChipLink
        href={`/workspace/${workspaceId}/integrations`}
        active={active === 'integrations'}
        mobileCompact
        aria-current={active === 'integrations' ? 'page' : undefined}
      >
        Integrations
      </ChipLink>
      <ChipLink
        href={`/workspace/${workspaceId}/skills`}
        active={active === 'skills'}
        mobileCompact
        aria-current={active === 'skills' ? 'page' : undefined}
      >
        Skills
      </ChipLink>
    </nav>
  )
}

/**
 * The header shared by workspace Integrations and Skills: titled Integrations whichever view is
 * open (as the sidebar names it), with the two views as {@link IntegrationTabs}.
 */
export function IntegrationTabsHeader({ active, workspaceId }: IntegrationTabsProps) {
  return (
    <ResourceHeader
      title='Integrations'
      tabs={<IntegrationTabs active={active} workspaceId={workspaceId} />}
    />
  )
}
