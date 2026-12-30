'use client'

import {
  activityListClass,
  ActivityRow,
  Chip,
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalFooter,
  ChipModalHeader,
  EmptyLine,
} from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
import { formatDayTimeRange } from '@/lib/core/utils/date-display'
import { organizationRoutes } from '@/lib/navigation/paths'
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
  const data = readableData(nearby)
  const link = useLinkCalendarEvent(organizationId, meetingId)
  const router = useRouter()
  const integrationsHref = organizationRoutes(organizationId).integrations
  const noCalendar = data?.calendars.length === 0 && !nearby.error

  const content = () => {
    if (!data) return nearby.error ? null : <LoadingStatus>Loading events…</LoadingStatus>
    const { calendars, events } = data
    if (calendars.length === 0)
      return nearby.error ? null : <EmptyLine>No calendar connected</EmptyLine>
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
              <ChipLink variant='border-shadow' href={integrationsHref}>
                Reconnect
              </ChipLink>
            ) : (
              <Chip
                leftIcon={RefreshCw}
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
                    linking ? 'Linking…' : formatDayTimeRange(event.startsAt, event.endsAt),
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
          unread.length < calendars.length && <EmptyLine>No events around this meeting</EmptyLine>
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
          {nearby.error && <QueryLoadError query={nearby} fallback="Couldn't load nearby events" />}
          {content()}
        </div>
        <ChipModalError>
          {link.error && getUserFacingErrorMessage(link.error, "Couldn't link event")}
        </ChipModalError>
      </ChipModalBody>
      {noCalendar && (
        <ChipModalFooter
          onCancel={onClose}
          primaryAction={{
            label: 'Connect calendar',
            onClick: () => router.push(integrationsHref),
          }}
        />
      )}
    </ChipModal>
  )
}
