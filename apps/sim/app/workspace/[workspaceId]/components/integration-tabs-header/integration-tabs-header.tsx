'use client'

import { ChipLink } from '@sim/emcn'
import { ResourceHeader } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'

interface IntegrationTabsHeaderProps {
  active: 'integrations' | 'skills'
  workspaceId: string
}

/**
 * The header shared by workspace Integrations and Skills: titled Integrations whichever view is
 * open (as the sidebar names it), with the two views as link tabs, since each is its own route.
 */
export function IntegrationTabsHeader({ active, workspaceId }: IntegrationTabsHeaderProps) {
  return (
    <ResourceHeader
      title='Integrations'
      tabs={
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
      }
    />
  )
}
