'use client'

import { ChipTabs } from '@sim/emcn'
import { noop } from '@sim/utils/helpers'
import { useParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { DetailsHeader } from '@/components/details-header/details-header'
import { LoadingStatus } from '@/components/ui'
import {
  MEETING_TABS,
  meetingParsers,
} from '@/app/o/[organizationId]/meetings/[meetingId]/search-params'
import { useMeetingsHref } from '@/app/o/[organizationId]/meetings/[meetingId]/use-meetings-href'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'

/**
 * The meeting page's Back and tabs while the meeting loads; its subject and commands depend on the
 * meeting. Most meetings are opened by their owner, who has the tabs. Back works; the tabs wait.
 */
export default function MeetingLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()
  const [{ tab }] = useQueryStates(meetingParsers)
  const meetingsHref = useMeetingsHref(organizationId)
  return (
    <Resource>
      <DetailsHeader
        backHref={meetingsHref}
        tabs={
          <div inert className='contents'>
            <ChipTabs
              aria-label='Meeting view'
              value={tab ?? 'summary'}
              options={MEETING_TABS}
              onChange={noop}
            />
          </div>
        }
      />
      <LoadingStatus>Loading meeting…</LoadingStatus>
    </Resource>
  )
}
