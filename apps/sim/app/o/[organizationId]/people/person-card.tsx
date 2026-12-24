'use client'

import type { Ref } from 'react'
import { ActivityRow, Avatar, Chip, ChipLink, DetailsPanel, OverflowText, Section } from '@sim/emcn'
import { ArrowUpRight, X } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states'
import { readableData } from '@/lib/api/client/errors'
import type { PeopleGraph } from '@/lib/api/contracts/people'
import { PersonDetails } from '@/app/o/[organizationId]/people/person-details'
import { useLogDetailsResize } from '@/app/workspace/[workspaceId]/logs/hooks'
import { usePerson } from '@/hooks/queries/people'

interface PersonCardProps {
  organizationId: string
  /** The person picked, from the chart, so their name and title show before their details. */
  person: PeopleGraph['people'][number] | undefined
  /** A link that picks someone in the chart. */
  pickHref: (memberId: string) => string
  /** The person's full profile, where an admin edits them. */
  profileHref: (memberId: string) => string
  onClose: () => void
  /** The card's box while it is open, for the chart to frame people clear of it. */
  ref: Ref<HTMLDivElement>
}

/**
 * The person picked, in a panel at the chart's end: who they are, their details and their direct
 * reports, each of whom the card can move to. It closes with its X or Escape, which picks no one.
 */
export function PersonCard({
  organizationId,
  person,
  pickHref,
  profileHref,
  onClose,
  ref,
}: PersonCardProps) {
  const { width, resize } = useLogDetailsResize()
  return (
    <DetailsPanel
      ref={person ? ref : undefined}
      open={Boolean(person)}
      width={width}
      resize={{ ...resize, label: 'Resize person details panel' }}
      aria-label='Person details'
      className='flex flex-col'
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
    >
      {person && (
        <>
          <div className='flex items-center gap-2 px-4 pt-4 pb-3'>
            <Avatar size='md' name={person.name} src={person.image} aria-hidden />
            <div className='flex min-w-0 flex-1 flex-col'>
              <h2 className='flex min-w-0 text-sm text-[var(--text-primary)]'>
                <OverflowText label={person.name} />
              </h2>
              {person.title && (
                <OverflowText
                  label={person.title}
                  className='text-caption text-[var(--text-muted)]'
                />
              )}
            </div>
            <ChipLink
              href={profileHref(person.memberId)}
              iconOnly
              size='sm'
              leftIcon={ArrowUpRight}
              aria-label='Open profile'
            />
            <Chip
              iconOnly
              size='sm'
              leftIcon={X}
              aria-label={`Close ${person.name}'s details`}
              onClick={onClose}
            />
          </div>
          <CardBody
            key={person.memberId}
            organizationId={organizationId}
            memberId={person.memberId}
            pickHref={pickHref}
          />
        </>
      )}
    </DetailsPanel>
  )
}

interface CardBodyProps {
  organizationId: string
  memberId: string
  pickHref: (memberId: string) => string
}

/** The card's details and reports, which scroll; keyed by person so each opens at its top. */
function CardBody({ organizationId, memberId, pickHref }: CardBodyProps) {
  const query = usePerson(organizationId, memberId)
  const data = readableData(query)
  return (
    <div className='flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pb-4'>
      {query.error && <QueryLoadError query={query} fallback="Couldn't load their details" />}
      {data && (
        <>
          <PersonDetails person={data.person} managerHref={pickHref} />
          <Section label='Direct reports' size='sm' bleed empty='No direct reports'>
            {data.reports.map((report) => (
              <ActivityRow
                key={report.memberId}
                href={pickHref(report.memberId)}
                leading={<Avatar size='sm' name={report.name} src={report.image} aria-hidden />}
                title={report.name}
                detail={report.title || report.email}
              />
            ))}
          </Section>
        </>
      )}
    </div>
  )
}
