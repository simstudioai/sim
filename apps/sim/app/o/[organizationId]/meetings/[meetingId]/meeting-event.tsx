'use client'

import { useState } from 'react'
import { Chip } from '@sim/emcn'
import { Calendar } from '@sim/emcn/icons'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { EventModal } from '@/app/o/[organizationId]/meetings/[meetingId]/event-modal'
import { formatEventTime } from '@/app/o/[organizationId]/meetings/format'

interface MeetingEventProps {
  organizationId: string
  meeting: Meeting
}

/** When a meeting was scheduled and how many were invited, where that is known. */
export function MeetingEvent({ organizationId, meeting }: MeetingEventProps) {
  const [isOpen, setIsOpen] = useState(false)
  const { calendarEvent, attendees } = meeting
  const details = [
    calendarEvent && formatEventTime(calendarEvent),
    attendees.length > 0 && (attendees.length === 1 ? '1 person' : `${attendees.length} people`),
  ]
    .filter(Boolean)
    .join(' · ')
  if (!details) return null
  return (
    <div className='-ml-2 mb-2 flex'>
      <Chip leftIcon={Calendar} aria-haspopup='dialog' onClick={() => setIsOpen(true)}>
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
