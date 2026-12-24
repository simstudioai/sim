'use client'

import { ChipTabs } from '@sim/emcn'
import { Mic } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { useQueryStates } from 'nuqs'
import {
  MEETING_COLUMNS,
  MEETING_VIEWS,
  MEETINGS_SEARCH_PLACEHOLDER,
} from '@/app/o/[organizationId]/meetings/columns'
import { meetingsParsers, meetingsUrlKeys } from '@/app/o/[organizationId]/meetings/search-params'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'

/**
 * The meetings list's own header, view switch and columns over an empty body, as every list paints
 * while its rows load.
 */
export default function MeetingsLoading() {
  const [{ view }] = useQueryStates(meetingsParsers, meetingsUrlKeys)
  return (
    <div inert aria-busy className='contents'>
      <ResourceChromeFallback
        icon={Mic}
        title='Meetings'
        tabs={
          <ChipTabs
            aria-label='Meetings shown'
            value={view}
            options={MEETING_VIEWS}
            onChange={noop}
          />
        }
        columns={MEETING_COLUMNS[view]}
        actions={[{ label: 'Record', icon: Mic }]}
        searchPlaceholder={MEETINGS_SEARCH_PLACEHOLDER}
      />
    </div>
  )
}
