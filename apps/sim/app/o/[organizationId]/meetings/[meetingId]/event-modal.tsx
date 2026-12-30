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
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { formatDayTimeRange } from '@/lib/core/utils/date-display'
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
            <p className='text-sm text-[var(--text-primary)]'>
              {formatDayTimeRange(calendarEvent.startsAt, calendarEvent.endsAt)}
            </p>
          </ChipModalField>
        )}
        {attendees.length > 0 && (
          <ChipModalField type='custom' title='People'>
            <ul className='flex flex-col gap-2'>
              {attendees.map(({ email, name, isOrganizer }) => (
                <li key={email} className='flex items-center gap-2'>
                  <Avatar size='xs' name={name ?? email} aria-hidden />
                  <div className='flex min-w-0 flex-1 flex-col'>
                    <OverflowText
                      label={name ?? email}
                      className='text-sm text-[var(--text-primary)]'
                    />
                    {name && (
                      <OverflowText
                        label={email}
                        className='text-caption text-[var(--text-muted)]'
                      />
                    )}
                  </div>
                  {isOrganizer && (
                    <span className='text-caption text-[var(--text-muted)]'>Organizer</span>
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
            hint='Only you can see this, but the summary may use it'
            value={calendarEvent.description}
            rows={6}
            viewOnly
          />
        )}
        <ChipModalError>
          {unlink.error && getUserFacingErrorMessage(unlink.error, "Couldn't unlink event")}
        </ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelLabel='Close'
        defaultAction='dismiss'
        secondaryActions={
          isOwner && calendarEvent
            ? [
                {
                  label: unlink.isPending ? 'Unlinking…' : 'Unlink',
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
