'use client'

import { ActivityRow } from '@sim/emcn/activity-row'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { Section } from '@sim/emcn/section'
import { FailureNotice } from '@sim/emcn/status'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import {
  DirectoryBack,
  DirectoryPage,
  DirectorySubject,
} from '@/app/(product)/_components/resource-directory/resource-directory'
import { usePeoplePath, usePersonProfile } from '@/app/(product)/_lib/data/people'
import { personHref } from '@/app/(product)/_lib/shared/people'
import { isRefusal } from '@/app/(product)/_lib/shared/query-view'
import { PersonDetails } from '@/app/(product)/o/[organizationId]/people/_components/person-details/person-details'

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
              <Button iconLeft='I129' href={profile.chartHref}>
                View in org chart
              </Button>
            }
          />
          <PersonDetails
            person={data.person}
            managerHref={
              data.person.manager ? profileHref(data.person.manager.memberId) : undefined
            }
          />
          <PageOverflow>
            <Section
              label='Direct reports'
              size='default'
              empty='No direct reports'
              actions={
                data.totalReports > data.reports.length && (
                  <Button
                    iconLeft='I030'
                    href={profile.chartHref}
                  >{`View all ${data.totalReports}`}</Button>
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
