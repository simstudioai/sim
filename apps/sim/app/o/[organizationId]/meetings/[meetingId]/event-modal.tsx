'use client'

import {
  Avatar,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  OverflowText,
} from '@sim/emcn'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { formatEventTime } from '@/app/o/[organizationId]/meetings/format'
import { useUnlinkCalendarEvent } from '@/hooks/queries/meetings'

interface EventModalProps {
  organizationId: string
  meeting: Meeting
  onClose: () => void
}

/** When a meeting was scheduled and who was invited; for its owner, also the invite and Unlink. */
export function EventModal({ organizationId, meeting, onClose }: EventModalProps) {
  const unlink = useUnlinkCalendarEvent(organizationId, meeting.id)
  const { calendarEvent, attendees, isOwner } = meeting
  const title = calendarEvent?.title ?? (calendarEvent ? 'Calendar event' : 'People invited')
  return (
    <ChipModal
      open
      onOpenChange={(open) => !open && onClose()}
      dismissDisabled={unlink.isPending}
      srTitle={title}
      size='sm'
    >
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        {calendarEvent && (
          <ChipModalField type='custom' title='Time'>
            <p className='text-[var(--text-body)] text-sm'>{formatEventTime(calendarEvent)}</p>
          </ChipModalField>
        )}
        {attendees.length > 0 && (
          <ChipModalField type='custom' title='People'>
            <ul className='flex flex-col gap-2'>
              {attendees.map(({ email, name, isOrganizer }) => (
                <li key={email} className='flex items-center gap-2.5'>
                  <Avatar size='xs' name={name ?? email} aria-hidden />
                  <div className='flex min-w-0 flex-1 flex-col'>
                    <OverflowText
                      label={name ?? email}
                      className='text-[var(--text-body)] text-sm'
                    />
                    {name && (
                      <OverflowText
                        label={email}
                        className='text-[var(--text-muted)] text-caption'
                      />
                    )}
                  </div>
                  {isOrganizer && (
                    <span className='text-[var(--text-muted)] text-caption'>Organizer</span>
                  )}
                </li>
              ))}
            </ul>
          </ChipModalField>
        )}
        {calendarEvent?.description && (
          <ChipModalField
            type='textarea'
            title='Invite'
            hint='Only you can see this, but the summary may use it.'
            value={calendarEvent.description}
            rows={6}
            viewOnly
          />
        )}
        <ChipModalError>{unlink.error?.message}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelLabel='Done'
        defaultAction='dismiss'
        secondaryActions={
          isOwner && calendarEvent
            ? [
                {
                  label: unlink.isPending ? 'Unlinking...' : 'Unlink',
                  disabled: unlink.isPending,
                  onClick: () => unlink.mutate(undefined, { onSuccess: onClose }),
                },
              ]
            : undefined
        }
      />
    </ChipModal>
  )
}
