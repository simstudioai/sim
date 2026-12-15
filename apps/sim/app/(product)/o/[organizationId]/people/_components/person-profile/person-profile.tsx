'use client'

import { ActivityRow } from '@sim/emcn/activity-row'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { PropertyList } from '@sim/emcn/property-list'
import { Section } from '@sim/emcn/section'
import { FailureNotice } from '@sim/emcn/status'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import {
  DirectoryBack,
  DirectoryPage,
  DirectorySubject,
} from '@/app/(product)/_components/resource-directory/resource-directory'
import { usePeoplePath, usePersonProfile } from '@/app/(product)/_lib/data/people'
import { type Person, personHref, SYNC_SOURCE_NAMES } from '@/app/(product)/_lib/shared/people'
import { isRefusal } from '@/app/(product)/_lib/shared/query-view'
import { formatCalendarDate, formatInstantDate } from '@/app/(product)/_lib/shared/time'

type Property = Parameters<typeof PropertyList>[0]['properties'][number]

function details(person: Person, managerHref: string | undefined): Property[] {
  const text = (id: string, label: string, value: string | null): Property[] =>
    value ? [{ id, label, kind: 'text', value }] : []
  return [
    {
      id: 'email',
      label: 'Email',
      kind: 'link',
      value: person.email,
      href: `mailto:${person.email}`,
    },
    ...text('department', 'Department', person.department),
    ...text('location', 'Location', person.location),
    ...(person.manager && managerHref
      ? [
          {
            id: 'manager',
            label: 'Manager',
            kind: 'link' as const,
            value: person.manager.name,
            href: managerHref,
          },
        ]
      : []),
    ...text(
      'start',
      'Start date',
      person.startDate && formatCalendarDate(person.startDate, 'full')
    ),
    ...text('costCenter', 'Cost center', person.costCenter),
    ...text('division', 'Division', person.division),
    ...text('employeeType', 'Employee type', person.employeeType),
    ...text('joined', 'Joined Sim', person.joinedAt && formatInstantDate(person.joinedAt)),
    ...text(
      'source',
      'Synced from',
      person.directorySource && SYNC_SOURCE_NAMES[person.directorySource]
    ),
  ]
}

interface PersonProfileProps {
  organizationId: string
  memberId: string
}

/**
 * A person's profile: who they are, their details and their direct reports, with the way to see
 * them in the org chart. Back returns to the view that opened it.
 */
export function PersonProfile({ organizationId, memberId }: PersonProfileProps) {
  const peoplePath = usePeoplePath()
  const profile = usePersonProfile(organizationId, memberId)
  const { data } = profile
  const profileHref = (id: string) => personHref(peoplePath, id, profile.originQuery)
  return (
    <DirectoryPage>
      <DirectoryBack href={profile.backHref} />
      {data ? (
        <>
          <DirectorySubject
            leading={
              <Avatar name={data.person.name} src={data.person.image ?? undefined} decorative />
            }
            title={data.person.name}
            detail={data.person.title || data.person.email}
            actions={
              <Button variant='outline' href={profile.chartHref}>
                View in org chart
              </Button>
            }
          />
          <PropertyList
            title='Details'
            properties={details(
              data.person,
              data.person.manager ? profileHref(data.person.manager.memberId) : undefined
            )}
          />
          <PageOverflow>
            <Section
              label='Direct reports'
              size='default'
              empty='No direct reports'
              actions={
                data.totalReports > data.reports.length && (
                  <Button href={profile.chartHref}>{`View all ${data.totalReports}`}</Button>
                )
              }
            >
              {data.reports.map((report) => (
                <ActivityRow
                  key={report.memberId}
                  href={profileHref(report.memberId)}
                  leading={<Avatar name={report.name} src={report.image ?? undefined} decorative />}
                  title={report.name}
                  detail={report.title || report.email}
                />
              ))}
            </Section>
          </PageOverflow>
        </>
      ) : isRefusal(profile.error) ? (
        <EmptyState
          title='This profile is unavailable'
          description='They may have left the organization, or the link may be out of date'
        />
      ) : (
        profile.error && (
          <FailureNotice
            message='The profile could not be loaded.'
            retrying={profile.retrying}
            onRetry={profile.retry}
          />
        )
      )}
    </DirectoryPage>
  )
}
