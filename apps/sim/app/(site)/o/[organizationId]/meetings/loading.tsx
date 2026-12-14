'use client'

import { ChipSwitch } from '@sim/emcn-legacy'
import { Mic } from '@sim/emcn-legacy/icons'
import { noop } from '@sim/utils/helpers'
import { useQueryStates } from 'nuqs'
import { MEETING_COLUMNS, MEETING_VIEWS } from '@/app/(site)/o/[organizationId]/meetings/columns'
import { MeetingsHeader } from '@/app/(site)/o/[organizationId]/meetings/components/meetings-header'
import { MeetingsTable } from '@/app/(site)/o/[organizationId]/meetings/components/meetings-table'
import { meetingsParsers, meetingsUrlKeys } from '@/app/(site)/o/[organizationId]/meetings/search-params'

/** The meetings list's own header, view switch and columns, with no rows yet. */
export default function MeetingsLoading() {
  const [{ view }] = useQueryStates(meetingsParsers, meetingsUrlKeys)
  return (
    <div inert aria-busy className='flex h-dvh flex-col bg-[var(--bg)]'>
      <MeetingsHeader
        actions={[{ id: 'record', text: 'Record', icon: Mic, variant: 'primary', onSelect: noop }]}
      >
        <h1 className='min-w-0 truncate'>Meetings</h1>
      </MeetingsHeader>
      <div className='flex shrink-0 px-4 py-2'>
        <ChipSwitch aria-label='Meetings shown' value={view} options={MEETING_VIEWS} onChange={noop} />
      </div>
      <MeetingsTable columns={MEETING_COLUMNS[view]} rows={[]} />
    </div>
  )
}
