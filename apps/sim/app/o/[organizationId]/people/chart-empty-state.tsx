import type { RefCallback } from 'react'
import { cn, EmptyLine, focusRingOutsetClass } from '@sim/emcn'
import Link from 'next/link'
import type { PersonSummary } from '@/lib/api/contracts/people'
import { organizationRoutes } from '@/lib/navigation/paths'
import { usePeople } from '@/hooks/queries/people'

interface ChartEmptyStateProps {
  organizationId: string
  person: PersonSummary
  /** The people view to carry to the profile, so its Back returns here. */
  profileQuery: string
  currentPersonRef: RefCallback<HTMLElement>
}

/**
 * The chart's empty line: nobody above or below this person, whose name opens their profile. Teams
 * elsewhere are browsed from the options bar's team picker; importing and directory sync stay in
 * the page header.
 */
export function ChartEmptyState({
  organizationId,
  person,
  profileQuery,
  currentPersonRef,
}: ChartEmptyStateProps) {
  const roots = usePeople(organizationId, '', '', { scope: 'roots' })
  const emptyOrganization = roots.isSuccess && !roots.data.pages[0]?.people[0]

  return (
    <EmptyLine inset='page'>
      <span ref={currentPersonRef} tabIndex={-1} className='outline-none'>
        {emptyOrganization ? (
          'No reporting lines yet'
        ) : (
          <>
            No reporting lines for{' '}
            <Link
              href={`${organizationRoutes(organizationId).person(person.memberId)}${profileQuery}`}
              className={cn(
                'rounded-sm text-[var(--text-primary)] hover-hover:underline',
                focusRingOutsetClass
              )}
            >
              {person.name}
            </Link>
          </>
        )}
      </span>
    </EmptyLine>
  )
}
