'use client'

import type { Ref } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { OverflowText } from '@sim/emcn/overflow-text'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { Section } from '@sim/emcn/section'
import { FailureNotice } from '@sim/emcn/status'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { usePersonDetails } from '@/app/(product)/_lib/data/people'
import type { PeopleGraph } from '@/app/(product)/_lib/shared/people'
import styles from '@/app/(product)/o/[organizationId]/people/_components/person-card/person-card.module.css'
import { PersonDetails } from '@/app/(product)/o/[organizationId]/people/_components/person-details/person-details'

interface PersonCardProps {
  organizationId: string
  /** The person from the chart, so their name and title show before their details arrive. */
  person: PeopleGraph['people'][number]
  /** A link that focuses someone in the chart with this card on them. */
  personHref: (memberId: string) => string
  onClose: () => void
  /** The card's own box, for the chart to frame people clear of it where it floats over the chart. */
  ref: Ref<HTMLElement>
}

/**
 * The person picked, in a card beside the chart: who they are, their details and their direct
 * reports, each of whom the card can move to. It slides in from the section's end and closes with
 * its X or Escape, which picks no one.
 */
export function PersonCard({ organizationId, person, personHref, onClose, ref }: PersonCardProps) {
  return (
    <aside
      ref={ref}
      className={styles.card}
      aria-label='Person details'
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
    >
      <header className={styles.header}>
        <Avatar name={person.name} src={person.image ?? undefined} size='row' decorative />
        <div className={styles.subject}>
          <h2 className={styles.name} data-type='T043'>
            <OverflowText text={person.name} />
          </h2>
          {person.title && (
            <p className={styles.role} data-type='T052'>
              <OverflowText text={person.title} />
            </p>
          )}
        </div>
        <Button
          size='sm'
          label='Close'
          aria-label={`Close ${person.name}'s details`}
          iconLeft='I105'
          onClick={onClose}
        />
      </header>
      <CardBody
        key={person.memberId}
        organizationId={organizationId}
        memberId={person.memberId}
        personHref={personHref}
      />
    </aside>
  )
}

interface CardBodyProps {
  organizationId: string
  memberId: string
  personHref: (memberId: string) => string
}

/** The card's details and reports, which scroll; keyed by person so each opens at its top. */
function CardBody({ organizationId, memberId, personHref }: CardBodyProps) {
  const details = usePersonDetails(organizationId, memberId)
  const edges = useScrollEdges<HTMLDivElement>('vertical')
  const { data } = details
  return (
    <div ref={edges} className={styles.body}>
      {data && (
        <>
          <PersonDetails
            person={data.person}
            managerHref={data.person.manager ? personHref(data.person.manager.memberId) : undefined}
          />
          <PageOverflow>
            <Section label='Direct reports' size='default' empty='No direct reports'>
              {data.reports.map((report) => (
                <ActivityRow
                  key={report.memberId}
                  href={personHref(report.memberId)}
                  leading={<Avatar name={report.name} src={report.image ?? undefined} decorative />}
                  title={report.name}
                  detail={report.title || report.email}
                />
              ))}
            </Section>
          </PageOverflow>
        </>
      )}
      {details.error && (
        <FailureNotice
          message='Their details could not be loaded.'
          retrying={details.retrying}
          onRetry={details.retry}
        />
      )}
    </div>
  )
}
