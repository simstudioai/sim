import type { MouseEvent, RefCallback } from 'react'
import { Chip } from '@sim/emcn'
import type { PersonSummary } from '@/lib/api/contracts/people'
import { ResourceEmptyLine } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import { usePeople } from '@/hooks/queries/people'

interface ChartEmptyStateProps {
  organizationId: string
  person: PersonSummary
  onFocus: (memberId: string, event: MouseEvent<HTMLButtonElement>) => void
  currentPersonRef: RefCallback<HTMLElement>
}

/**
 * The chart's empty line: nobody above or below this person. When the organization has teams
 * elsewhere it offers one to explore; importing and directory sync stay in the page header.
 */
export function ChartEmptyState({
  organizationId,
  person,
  onFocus,
  currentPersonRef,
}: ChartEmptyStateProps) {
  const roots = usePeople(organizationId, '', '', { scope: 'roots' })
  const firstTeam = roots.isSuccess ? roots.data.pages[0]?.people[0] : undefined
  const emptyOrganization = roots.isSuccess && !firstTeam

  return (
    <ResourceEmptyLine>
      <span className='flex flex-wrap items-center gap-2'>
        <span ref={currentPersonRef} tabIndex={-1} className='outline-none'>
          {emptyOrganization ? 'No reporting lines yet' : `No reporting lines for ${person.name}`}
        </span>
        {firstTeam && (
          <Chip onClick={(event) => onFocus(firstTeam.memberId, event)}>Explore a team</Chip>
        )}
      </span>
    </ResourceEmptyLine>
  )
}
