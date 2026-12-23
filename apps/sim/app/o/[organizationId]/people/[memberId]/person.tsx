'use client'

import { useState } from 'react'
import { ActivityRow, Avatar, Chip, ChipLink, EmptyLine, Section } from '@sim/emcn'
import { Eye, Pencil, Settings, Users } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import { QueryLoadError } from '@/components/resource-states'
import { isApiClientError, readableData } from '@/lib/api/client/errors'
import { organizationRoutes } from '@/lib/navigation/paths'
import { DetailsHeader } from '@/app/o/[organizationId]/components/details-header'
import { PersonModal } from '@/app/o/[organizationId]/people/[memberId]/person-modal'
import { PersonDetails } from '@/app/o/[organizationId]/people/person-details'
import { peopleParsers, serializePeopleView } from '@/app/o/[organizationId]/people/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { DetailSection } from '@/app/workspace/[workspaceId]/components/credential-detail'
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
  // A transient refresh failure keeps the loaded profile and any edit open on it; a refusal does not.
  const data = readableData(query)
  const profileHref = (id: string) =>
    `${routes.person(id)}${serializePeopleView({ focus: focus || memberId, search })}`
  const chartHref = serializePeopleView(routes.people, { focus: data?.person.memberId ?? memberId })

  return (
    <div className='flex h-full flex-col bg-[var(--bg)]'>
      <DetailsHeader
        backHref={serializePeopleView(routes.people, { focus: focus || memberId, search })}
        subject={
          data && {
            title: data.person.name,
            leading: (
              <Avatar size='sm' name={data.person.name} src={data.person.image} aria-hidden />
            ),
            detail: data.person.title || data.person.email,
            actions: (
              <>
                <ChipLink href={chartHref} leftIcon={Users}>
                  View in org chart
                </ChipLink>
                {viewer.isAdmin && data.person.userId && (
                  <ChipLink href={routes.member(data.person.userId)} leftIcon={Settings}>
                    Manage member
                  </ChipLink>
                )}
                {viewer.isAdmin && !data.person.directorySource && (
                  <Chip leftIcon={Pencil} onClick={() => setEditing(true)}>
                    Edit
                  </Chip>
                )}
              </>
            ),
          }
        }
      />
      <div className='min-h-0 flex-1 overflow-y-auto px-4 pb-[env(safe-area-inset-bottom)] md:[scrollbar-gutter:stable] md:px-page-inline'>
        <div className='mx-auto flex w-full max-w-page flex-col gap-8 pt-4 pb-page-block'>
          {query.error && !notFound && (
            <QueryLoadError query={query} fallback="Couldn't load this person" />
          )}
          {!data ? (
            notFound && <EmptyLine>Member not found</EmptyLine>
          ) : (
            <>
              <DetailSection title='Details'>
                <PersonDetails person={data.person} managerHref={profileHref} />
              </DetailSection>
              <Section
                label='Direct reports'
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
        </div>
      </div>
      {editing && data && !data.person.directorySource && (
        <PersonModal
          organizationId={organizationId}
          person={data.person}
          onClose={() => setEditing(false)}
        />
      )}
    </div>
  )
}
