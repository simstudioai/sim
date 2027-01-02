'use client'

import { useState } from 'react'
import { Chip } from '@sim/emcn'
import { Calendar } from '@sim/emcn/icons'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { countLabel } from '@/lib/core/utils/count-label'
import { formatDayTimeRange } from '@/lib/core/utils/date-display'
import { EventModal } from '@/app/o/[organizationId]/meetings/[meetingId]/event-modal'

interface MeetingEventProps {
  organizationId: string
  meeting: Meeting
}

/** When a meeting was scheduled and how many were invited, where that is known. */
export function MeetingEvent({ organizationId, meeting }: MeetingEventProps) {
  const [isOpen, setIsOpen] = useState(false)
  const { calendarEvent, attendees } = meeting
  const details = [
    calendarEvent && formatDayTimeRange(calendarEvent.startsAt, calendarEvent.endsAt),
    attendees.length > 0 && countLabel(attendees.length, 'person', 'people'),
  ]
    .filter(Boolean)
    .join(' · ')
  if (!details) return null
  return (
    <div className='mb-2 flex'>
      <Chip leftIcon={Calendar} edge='start' aria-haspopup='dialog' onClick={() => setIsOpen(true)}>
        {details}
      </Chip>
      {isOpen && (
        <EventModal
          organizationId={organizationId}
          meeting={meeting}
          onClose={() => setIsOpen(false)}
        />
      )}
    </div>
  )
}
