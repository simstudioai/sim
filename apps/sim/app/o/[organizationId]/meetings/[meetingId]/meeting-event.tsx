'use client'

import { useState } from 'react'
import { Chip } from '@sim/emcn'
import { Calendar } from '@sim/emcn/icons'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { EventModal } from '@/app/o/[organizationId]/meetings/[meetingId]/event-modal'
import { LinkEventModal } from '@/app/o/[organizationId]/meetings/[meetingId]/link-event-modal'
import { formatEventTime } from '@/app/o/[organizationId]/meetings/format'

interface MeetingEventProps {
  organizationId: string
  meeting: Meeting
}

/** A meeting's calendar event and who was invited to it or, without one, its owner's way to link it. */
export function MeetingEvent({ organizationId, meeting }: MeetingEventProps) {
  const [modal, setModal] = useState<'event' | 'link' | null>(null)
  const { calendarEvent, attendees, importSource, isOwner } = meeting
  const details = [
    calendarEvent && formatEventTime(calendarEvent),
    attendees.length > 0 && (attendees.length === 1 ? '1 person' : `${attendees.length} people`),
  ]
    .filter(Boolean)
    .join(' · ')
  if (!details && (!isOwner || importSource)) return null
  const close = () => setModal(null)
  return (
    <div className='-ml-2 mb-2 flex'>
      <Chip
        leftIcon={Calendar}
        aria-haspopup='dialog'
        onClick={() => setModal(details ? 'event' : 'link')}
      >
        {details || 'Link calendar event'}
      </Chip>
      {modal === 'event' && (
        <EventModal organizationId={organizationId} meeting={meeting} onClose={close} />
      )}
      {modal === 'link' && (
        <LinkEventModal organizationId={organizationId} meetingId={meeting.id} onClose={close} />
      )}
    </div>
  )
}
