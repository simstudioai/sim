'use client'

import {
  activityListClass,
  ActivityRow,
  Chip,
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalHeader,
} from '@sim/emcn'
import { EmptyState } from '@/components/empty-state/empty-state'
import { ResourceLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { organizationRoutes } from '@/lib/navigation/paths'
import { formatEventTime } from '@/app/o/[organizationId]/meetings/format'
import { useLinkCalendarEvent, useMeetingCalendarEvents } from '@/hooks/queries/meetings'

const TITLE = 'Link calendar event'

interface LinkEventModalProps {
  organizationId: string
  meetingId: string
  onClose: () => void
}

/** Picks a meeting's event from those around it on its owner's calendars. */
export function LinkEventModal({ organizationId, meetingId, onClose }: LinkEventModalProps) {
  const nearby = useMeetingCalendarEvents(organizationId, meetingId)
  const data = isBlockingQueryError(nearby) ? undefined : nearby.data
  const link = useLinkCalendarEvent(organizationId, meetingId)

  const connect = (label: string) => (
    <ChipLink variant='border-shadow' href={organizationRoutes(organizationId).integrations}>
      {label}
    </ChipLink>
  )

  const content = () => {
    if (!data) return nearby.error ? null : <LoadingStatus>Loading events…</LoadingStatus>
    const { calendars, events } = data
    if (calendars.length === 0)
      return nearby.error ? null : (
        <EmptyState title='No calendar connected' action={connect('Connect calendar')} />
      )
    const unread = calendars.filter(({ status }) => status !== 'read')
    return (
      <>
        {unread.map(({ provider, account, status }) => (
          <div
            key={`${provider} ${account}`}
            role='status'
            className='mb-2 flex items-center gap-2 text-sm text-[var(--text-primary)]'
          >
            <p className='min-w-0 flex-1 break-words'>
              {status === 'reconnect'
                ? `${account} needs to be reconnected`
                : `${account} can't be reached right now`}
            </p>
            {status === 'reconnect' ? (
              connect('Reconnect')
            ) : (
              <Chip
                variant='border-shadow'
                disabled={nearby.isFetching}
                onClick={() => void nearby.refetch()}
              >
                {nearby.isFetching ? 'Retrying…' : 'Try again'}
              </Chip>
            )}
          </div>
        ))}
        {events.length > 0 ? (
          <ul className={activityListClass}>
            {events.map((event) => {
              const title = event.title ?? 'Untitled event'
              const linking = link.isPending && link.variables.eventId === event.eventId
              return (
                <ActivityRow
                  key={`${event.calendarId} ${event.eventId}`}
                  title={title}
                  detail={[
                    linking ? 'Linking…' : formatEventTime(event),
                    calendars.length > 1 && event.account,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  disabled={link.isPending}
                  onOpen={() => link.mutate(event, { onSuccess: onClose })}
                  aria-label={`Link ${title}`}
                />
              )
            })}
          </ul>
        ) : (
          !nearby.error &&
          unread.length < calendars.length && <EmptyState title='No events around this meeting' />
        )}
      </>
    )
  }

  return (
    <ChipModal
      open
      onOpenChange={(open) => !open && onClose()}
      dismissDisabled={link.isPending}
      srTitle={TITLE}
      size='sm'
    >
      <ChipModalHeader onClose={onClose}>{TITLE}</ChipModalHeader>
      <ChipModalBody>
        <div className='flex min-h-40 flex-col px-2'>
          {nearby.error && (
            <ResourceLoadError
              message={getUserFacingErrorMessage(nearby.error, "Couldn't load nearby events")}
              onRetry={() => void nearby.refetch()}
              isRetrying={nearby.isFetching}
            />
          )}
          {content()}
        </div>
        <ChipModalError>{link.error?.message}</ChipModalError>
      </ChipModalBody>
    </ChipModal>
  )
}
