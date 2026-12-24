'use client'

import { useState } from 'react'
import { ActivityRow, Avatar, ChipLink, EmptyLine, Section } from '@sim/emcn'
import { Eye, Settings, Users } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import { DetailsPage } from '@/components/details-header/details-header'
import { QueryLoadError } from '@/components/resource-states'
import { isApiClientError, readableData } from '@/lib/api/client/errors'
import { organizationRoutes } from '@/lib/navigation/paths'
import { PersonModal } from '@/app/o/[organizationId]/people/[memberId]/person-modal'
import { PersonDetails } from '@/app/o/[organizationId]/people/person-details'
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
  const profileHref = (id: string) =>
    `${routes.person(id)}${serializePeopleView({ focus: focus || memberId, search })}`
  const chartHref = serializePeopleView(routes.people, { focus: data?.person.memberId ?? memberId })

  return (
    <DetailsPage
      backHref={serializePeopleView(routes.people, { focus: focus || memberId, search })}
      subject={
        data && {
          title: data.person.name,
          leading: <Avatar size='sm' name={data.person.name} src={data.person.image} aria-hidden />,
          detail: data.person.title || data.person.email,
          controls: (
            <>
              <ChipLink href={chartHref} leftIcon={Users}>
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
        <QueryLoadError query={query} fallback="Couldn't load this person" />
      )}
      {!data ? (
        notFound ? (
          <EmptyLine>Member not found</EmptyLine>
        ) : (
          refused && <EmptyLine>This profile is unavailable</EmptyLine>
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
                <ChipLink href={chartHref} leftIcon={Eye}>
                  View all {data.totalReports}
                </ChipLink>
              )
            }
          >
            {data.reports.map((report) => (
              <ActivityRow
                key={report.memberId}
                leading={<Avatar size='sm' name={report.name} src={report.image} aria-hidden />}
                title={report.name}
                detail={report.title ?? report.email}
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
