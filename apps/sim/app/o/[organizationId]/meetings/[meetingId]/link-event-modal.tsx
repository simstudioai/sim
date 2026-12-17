'use client'

import {
  Chip,
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalHeader,
} from '@sim/emcn'
import { EmptyState } from '@/components/empty-state/empty-state'
import { organizationRoutes } from '@/lib/navigation/paths'
import { formatEventTime } from '@/app/o/[organizationId]/meetings/format'
import { LoadingStatus } from '@/app/o/[organizationId]/people/loading-status'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { ResourceLoadError } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { useLinkCalendarEvent, useMeetingCalendarEvents } from '@/hooks/queries/meetings'

const TITLE = 'Link calendar event'

interface LinkEventModalProps {
  organizationId: string
  meetingId: string
  onClose: () => void
}

/** Picks a meeting's event from those around it on its owner's calendars. */
export function LinkEventModal({ organizationId, meetingId, onClose }: LinkEventModalProps) {
  const { searchAccess } = useOrganizationContext()
  const nearby = useMeetingCalendarEvents(organizationId, meetingId)
  const link = useLinkCalendarEvent(organizationId, meetingId)

  const connect = (label: string) =>
    searchAccess.memberScoped && (
      <ChipLink variant='border' href={organizationRoutes(organizationId).integrations}>
        {label}
      </ChipLink>
    )

  const content = () => {
    if (!nearby.data)
      return nearby.error ? (
        <ResourceLoadError message={nearby.error.message} onRetry={() => void nearby.refetch()} />
      ) : (
        <LoadingStatus>Loading events…</LoadingStatus>
      )
    const { calendars, events } = nearby.data
    if (calendars.length === 0)
      return <EmptyState title='No calendar connected' action={connect('Connect calendar')} />
    const unread = calendars.filter(({ status }) => status !== 'read')
    return (
      <>
        {unread.map(({ provider, account, status }) => (
          <div
            key={`${provider} ${account}`}
            role='status'
            className='mb-2 flex items-center gap-2 text-[var(--text-body)] text-small'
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
                variant='border'
                disabled={nearby.isFetching}
                onClick={() => void nearby.refetch()}
              >
                {nearby.isFetching ? 'Retrying...' : 'Retry'}
              </Chip>
            )}
          </div>
        ))}
        {events.length > 0 ? (
          <div className={RESOURCE_LIST_STACK}>
            {events.map((event) => {
              const title = event.title ?? 'Untitled event'
              const linking = link.isPending && link.variables.eventId === event.eventId
              return (
                <SettingsResourceRow
                  key={`${event.calendarId} ${event.eventId}`}
                  title={title}
                  description={[
                    linking ? 'Linking...' : formatEventTime(event),
                    calendars.length > 1 && event.account,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  clickLabel={`Link ${title}`}
                  disabled={link.isPending}
                  onClick={() => link.mutate(event, { onSuccess: onClose })}
                />
              )
            })}
          </div>
        ) : (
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
        <div className='flex min-h-[160px] flex-col px-2'>{content()}</div>
        <ChipModalError>{link.error?.message}</ChipModalError>
      </ChipModalBody>
    </ChipModal>
  )
}
