'use client'

import { ChipLink } from '@sim/emcn'
import type { SettingsAction } from '@/components/settings/settings-header'
import { ResourceHeader } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import { READING_FRAME_CLASS } from '@/app/workspace/[workspaceId]/components/resource/reading-column'

interface IntegrationTabsHeaderProps {
  active: 'integrations' | 'skills'
  workspaceId: string
  /** The open view's own actions (e.g. skills' "New skill"), in the header's action lane. */
  actions?: SettingsAction[]
}

/**
 * The page header shared by workspace integrations and skills: the resource page header, titled
 * Integrations whichever view is open (as the sidebar row names it), with the two views as tabs
 * under the title, where every page keeps its view tabs, framed on the 768px reading column. The
 * tabs are links, since each view is its own route.
 */
export function IntegrationTabsHeader({
  active,
  workspaceId,
  actions,
}: IntegrationTabsHeaderProps) {
  return (
    <div className={READING_FRAME_CLASS}>
      <ResourceHeader
        reading
        title='Integrations'
        actions={actions}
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
    </div>
  )
}
