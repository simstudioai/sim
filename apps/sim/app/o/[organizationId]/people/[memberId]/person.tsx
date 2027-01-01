'use client'

import { useState } from 'react'
import { Avatar, ChipLink, Section } from '@sim/emcn'
import { Eye, Settings } from '@sim/emcn/icons'
import { formatCount } from '@sim/utils/formatting'
import { useQueryStates } from 'nuqs'
import { DetailsPage } from '@/components/details-header/details-header'
import { EmptyState } from '@/components/empty-state/empty-state'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { isApiClientError, readableData } from '@/lib/api/client/errors'
import { organizationRoutes } from '@/lib/navigation/paths'
import { PersonModal } from '@/app/o/[organizationId]/people/[memberId]/person-modal'
import { PersonDetails, PersonRow } from '@/app/o/[organizationId]/people/person-details'
import { peopleParsers, serializePeopleView } from '@/app/o/[organizationId]/people/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { editAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { usePerson } from '@/hooks/queries/people'

interface PersonProps {
  organizationId: string
  memberId: string
}

/**
 * One person's profile: Back to the chart, the person with their commands, their details, and the
 * people who report to them.
 */
export function Person({ organizationId, memberId }: PersonProps) {
  const { viewer } = useOrganizationContext()
  const [{ focus, search }] = useQueryStates(peopleParsers)
  const query = usePerson(organizationId, memberId)
  const [editing, setEditing] = useState(false)
  const routes = organizationRoutes(organizationId)
  const notFound = isApiClientError(query.error) && query.error.status === 404
  const refused = isApiClientError(query.error) && query.error.status === 403
  // A transient refresh failure keeps the loaded profile and any edit open on it; a refusal does not.
  const data = readableData(query)
  const view = { focus: focus || memberId, search }
  const profileHref = (id: string) => `${routes.person(id)}${serializePeopleView(view)}`
  const chartHref = serializePeopleView(routes.people, { focus: memberId })

  return (
    <DetailsPage
      backHref={serializePeopleView(routes.people, view)}
      subject={
        data && {
          title: data.person.name || data.person.email,
          leading: (
            <Avatar
              size='sm'
              name={data.person.name || data.person.email}
              src={data.person.image}
              aria-hidden
            />
          ),
          detail: data.person.title || data.person.email,
          controls: (
            <>
              <ChipLink href={chartHref} leftIcon={Eye} edge='end'>
                View in org chart
              </ChipLink>
              {viewer.isAdmin && data.person.userId && (
                <ChipLink href={routes.member(data.person.userId)} leftIcon={Settings}>
                  Manage member
                </ChipLink>
              )}
            </>
          ),
          actions:
            viewer.isAdmin && !data.person.directorySource
              ? [editAction(() => setEditing(true))]
              : undefined,
        }
      }
    >
      {query.error && !notFound && !refused && (
        <QueryLoadError query={query} fallback="Couldn't load person" />
      )}
      {!data ? (
        notFound || refused ? (
          <EmptyState
            inset='none'
            title={notFound ? 'Profile not found' : 'This profile is unavailable'}
          />
        ) : (
          !query.error && <LoadingStatus>Loading person…</LoadingStatus>
        )
      ) : (
        <>
          <PersonDetails person={data.person} managerHref={profileHref} />
          <Section
            label='Direct reports'
            bleed
            empty='No direct reports'
            actions={
              data.totalReports > data.reports.length && (
                <ChipLink href={chartHref} leftIcon={Eye} edge='end'>
                  View all {formatCount(data.totalReports)}
                </ChipLink>
              )
            }
          >
            {data.reports.map((report) => (
              <PersonRow
                key={report.memberId}
                person={report}
                href={profileHref(report.memberId)}
              />
            ))}
          </Section>
        </>
      )}
      {editing && data && !data.person.directorySource && (
        <PersonModal
          organizationId={organizationId}
          person={data.person}
          onClose={() => setEditing(false)}
        />
      )}
    </DetailsPage>
  )
}
