'use client'

import { ChipTabs } from '@sim/emcn'
import { noop } from '@sim/utils/helpers'
import { useParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { organizationRoutes } from '@/lib/navigation/paths'
import { DetailsHeader } from '@/app/o/[organizationId]/components/details-header'
import {
  MEETING_TABS,
  meetingParsers,
} from '@/app/o/[organizationId]/meetings/[meetingId]/search-params'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'

/**
 * The meeting page's Back and tabs while the meeting loads; its subject and commands depend on the
 * meeting. Most meetings are opened by their owner, who has the tabs.
 */
export default function MeetingLoading() {
  const { organizationId } = useParams<{ organizationId: string }>()
  const [{ tab }] = useQueryStates(meetingParsers)
  return (
    <div inert aria-busy className='contents'>
      <Resource>
        <DetailsHeader
          backHref={organizationRoutes(organizationId).meetings}
          tabs={
            <ChipTabs
              aria-label='Meeting view'
              value={tab ?? 'summary'}
              options={MEETING_TABS}
              onChange={noop}
            />
          }
        />
      </Resource>
    </div>
  )
}
