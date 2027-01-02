'use client'

import { type Ref, useRef } from 'react'
import {
  Avatar,
  Chip,
  ChipLink,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  Section,
  useScrollEdges,
} from '@sim/emcn'
import { ArrowUpRight, X } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { readableData } from '@/lib/api/client/errors'
import type { PeopleGraph } from '@/lib/api/contracts/people'
import { PersonDetails, PersonRow } from '@/app/o/[organizationId]/people/person-details'
import { usePerson } from '@/hooks/queries/people'

interface PersonCardProps {
  organizationId: string
  /** The person picked, from the chart, so their name and title show before their details. */
  person: PeopleGraph['people'][number]
  /** Where a link to someone leads: their place in the chart, or their profile. */
  personHref: (memberId: string) => string
  /** Picks someone in the chart in place, as a click on them there does. */
  onPick: (memberId: string) => void
  /** Whether someone is in the chart, which is capped. */
  inChart: (memberId: string) => boolean
  /** The person's full profile, where an admin edits them. */
  profileHref: (memberId: string) => string
  onClose: () => void
  /** The card's box, for the chart to frame people clear of it where it floats over the chart. */
  ref: Ref<HTMLElement>
}

/**
 * The person picked, in a bordered card inset at the chart's end: who they are, their details and
 * their direct reports, each of whom the card can move to. It slides in from the end and closes
 * with its X or Escape, which picks no one. On a narrow stage it floats over the chart's end.
 */
export function PersonCard({
  organizationId,
  person,
  personHref,
  onPick,
  inChart,
  profileHref,
  onClose,
  ref,
}: PersonCardProps) {
  return (
    <aside
      ref={ref}
      aria-label='Person details'
      className='order-last mr-4 mb-page-block flex min-h-0 w-88.5 flex-none flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-4 md:mr-12 @max-[640px]/stage:absolute @max-[640px]/stage:inset-y-0 @max-[640px]/stage:right-0 @max-[640px]/stage:z-10 @max-[640px]/stage:max-w-[calc(100%-2rem)] @max-[640px]/stage:shadow-medium'
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
    >
      <div className='flex items-center gap-2 p-4'>
        <Avatar size='md' name={person.name} src={person.image} aria-hidden />
        <div className='flex min-w-0 flex-1 flex-col'>
          <h2 className='flex min-w-0 text-sm text-[var(--text-primary)]'>
            <OverflowText label={person.name} />
          </h2>
          {person.title && (
            <OverflowText label={person.title} className='text-caption text-[var(--text-muted)]' />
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
          edge='end'
          aria-label={`Close ${person.name}'s details`}
          onClick={onClose}
        />
      </div>
      <CardBody
        key={person.memberId}
        organizationId={organizationId}
        memberId={person.memberId}
        personHref={personHref}
        pickInPlace={(id) => (inChart(id) ? onPick : undefined)}
      />
    </aside>
  )
}

interface CardBodyProps {
  organizationId: string
  memberId: string
  /** Where a link to someone leads: their place in the chart, or their profile. */
  personHref: (memberId: string) => string
  /** Picks someone in place, for those the chart holds. */
  pickInPlace: (memberId: string) => ((memberId: string) => void) | undefined
}

/** The card's details and reports, which scroll; keyed by person so each opens at its top. */
function CardBody({ organizationId, memberId, personHref, pickInPlace }: CardBodyProps) {
  const query = usePerson(organizationId, memberId)
  const data = readableData(query)
  const scrollRef = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(scrollRef)
  return (
    <div
      ref={scrollRef}
      {...scrollFadeAttributes(edges)}
      className={cn(
        'flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pb-4',
        scrollFadeClass
      )}
    >
      {query.error && <QueryLoadError query={query} fallback="Couldn't load person" />}
      {!data ? (
        !query.error && <LoadingStatus>Loading person…</LoadingStatus>
      ) : (
        <>
          <PersonDetails
            size='sm'
            person={data.person}
            managerHref={personHref}
            onPick={data.person.manager ? pickInPlace(data.person.manager.memberId) : undefined}
          />
          <Section label='Direct reports' size='sm' bleed empty='No direct reports'>
            {data.reports.map((report) => (
              <PersonRow
                key={report.memberId}
                person={report}
                href={personHref(report.memberId)}
                onPick={pickInPlace(report.memberId)}
              />
            ))}
          </Section>
        </>
      )}
    </div>
  )
}
