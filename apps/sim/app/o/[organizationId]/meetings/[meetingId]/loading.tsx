'use client'

import { ChipTabs } from '@sim/emcn'
import { Mic } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { useQueryStates } from 'nuqs'
import {
  MEETING_TABS,
  meetingParsers,
} from '@/app/o/[organizationId]/meetings/[meetingId]/search-params'
import type { BreadcrumbItem } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'

const BREADCRUMBS: BreadcrumbItem[] = [
  { label: 'Meetings', onClick: noop },
  { label: '…', terminal: true },
]

/**
 * The meeting page's header and tabs while the meeting loads; its actions depend on the meeting.
 * Most meetings are opened by their owner, who has the tabs.
 */
export default function MeetingLoading() {
  const [{ tab }] = useQueryStates(meetingParsers)
  return (
    <div inert aria-busy className='contents'>
      <Resource>
        <Resource.Header
          icon={Mic}
          breadcrumbs={BREADCRUMBS}
          aside={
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
