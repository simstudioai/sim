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
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'

/** The meetings list's own header, view switch and columns, with no rows yet. */
export default function MeetingsLoading() {
  const [{ view }] = useQueryStates(meetingsParsers, meetingsUrlKeys)
  return (
    <div inert aria-busy className='contents'>
      <Resource>
        <Resource.Header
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
        />
        <Resource.Options
          search={{ value: '', onChange: noop, placeholder: MEETINGS_SEARCH_PLACEHOLDER }}
          actions={[{ label: 'Record', icon: Mic, onSelect: noop }]}
        />
        <Resource.Table columns={MEETING_COLUMNS[view]} rows={[]} />
      </Resource>
    </div>
  )
}
