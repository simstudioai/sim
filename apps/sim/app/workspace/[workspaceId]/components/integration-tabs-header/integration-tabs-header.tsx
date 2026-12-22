'use client'

import type { ReactNode } from 'react'
import { ChipLink } from '@sim/emcn'
import { ResourceHeader } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'

interface IntegrationTabsHeaderProps {
  active: 'integrations' | 'skills'
  workspaceId: string
  /** Trailing actions for the owning page (e.g. skills' "Add to Sim"). */
  rightSlot?: ReactNode
}

const TITLES = { integrations: 'Integrations', skills: 'Skills' } as const

/**
 * The page header shared by workspace integrations and skills: the resource page header, titled
 * by the open view, with the two views as tabs in its top lane.
 */
export function IntegrationTabsHeader({
  active,
  workspaceId,
  rightSlot,
}: IntegrationTabsHeaderProps) {
  return (
    <ResourceHeader
      title={TITLES[active]}
      aside={
        <>
          <ChipLink
            href={`/workspace/${workspaceId}/integrations`}
            active={active === 'integrations'}
          >
            Integrations
          </ChipLink>
          <ChipLink href={`/workspace/${workspaceId}/skills`} active={active === 'skills'}>
            Skills
          </ChipLink>
          {rightSlot}
        </>
      }
    />
  )
}
