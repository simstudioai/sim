'use client'

import { activityListClass, ActivityRow, Avatar, cn } from '@sim/emcn'
import { formatDay } from '@sim/utils/formatting'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { OrganizationHomeEmail } from '@/lib/api/contracts/organization-home'
import {
  type AccountWidgetConnection,
  AccountWidgetFrame,
} from '@/app/o/[organizationId]/home/components/home-widgets/account-widget'
import { isHomeReadRefused, useOrganizationHomeEmail } from '@/hooks/queries/organization-home'

const DAY_MS = 24 * 60 * 60 * 1000

/** Today's mail by its time, this week's by its weekday, older mail by its date. */
function receivedLabel(receivedAt: string, now: number) {
  const instant = new Date(receivedAt)
  const sameDay = new Date(now).toDateString() === instant.toDateString()
  if (sameDay) return instant.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (now - instant.getTime() < 6 * DAY_MS)
    return instant.toLocaleDateString(undefined, { weekday: 'short' })
  return formatDay(receivedAt)
}

interface ThreadRowProps {
  thread: OrganizationHomeEmail['threads'][number]
  now: number
}

function ThreadRow({ thread, now }: ThreadRowProps) {
  const title =
    thread.messageCount === undefined ? thread.sender : `${thread.sender} (${thread.messageCount})`
  const leading = <Avatar size='sm' name={thread.sender} aria-hidden />
  const textMetadata = <span className='tabular-nums'>{receivedLabel(thread.receivedAt, now)}</span>
  return thread.url.startsWith('https://') ? (
    <ActivityRow
      leading={leading}
      title={title}
      detail={thread.subject}
      textMetadata={textMetadata}
      href={thread.url}
    />
  ) : (
    <ActivityRow
      leading={leading}
      title={title}
      detail={thread.subject}
      textMetadata={textMetadata}
      readOnly
    />
  )
}

interface EmailWidgetProps {
  organizationId: string
  userId: string
  connection: AccountWidgetConnection
}

/**
 * Email: the latest mail across the email accounts the viewer connected, read as them. Senders and
 * subjects only, never excerpts; the list scrolls past a handful of rows.
 */
export function EmailWidget({ organizationId, userId, connection }: EmailWidgetProps) {
  const email = useOrganizationHomeEmail(
    { organizationId, userId },
    { enabled: connection.connected }
  )
  if (isHomeReadRefused(email.error)) return null
  const data = isBlockingQueryError(email) ? undefined : email.data
  const threads = data?.threads ?? []
  const now = Date.now()
  return (
    <AccountWidgetFrame
      label='Email'
      noun='email'
      connection={connection}
      read={{
        isPending: email.isPending,
        isError: email.isError,
        isRetrying: email.isFetching,
        accounts: data?.accounts,
        refetch: () => void email.refetch(),
      }}
      emptyLabel='No mail in your inbox'
    >
      {threads.length > 0 && (
        <div className='max-h-80 overflow-y-auto overscroll-contain'>
          <ul className={cn(activityListClass, 'mx-0')}>
            {threads.map((thread) => (
              <ThreadRow key={`${thread.credentialId}:${thread.id}`} thread={thread} now={now} />
            ))}
          </ul>
        </div>
      )}
    </AccountWidgetFrame>
  )
}
