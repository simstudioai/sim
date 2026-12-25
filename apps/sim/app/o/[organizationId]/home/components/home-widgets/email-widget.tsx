'use client'

import { activityListClass, ActivityRow, Avatar, cn } from '@sim/emcn'
import { formatReceivedAt } from '@sim/utils/formatting'
import { isRefusedReadError, readableData } from '@/lib/api/client/errors'
import type { OrganizationHomeEmail } from '@/lib/api/contracts/organization-home'
import {
  type AccountWidgetConnection,
  AccountWidgetFrame,
} from '@/app/o/[organizationId]/home/components/home-widgets/account-widget'
import { useOrganizationHomeEmail } from '@/hooks/queries/organization-home'

interface ThreadRowProps {
  thread: OrganizationHomeEmail['threads'][number]
  now: number
}

function ThreadRow({ thread, now }: ThreadRowProps) {
  const title =
    thread.messageCount === undefined ? thread.sender : `${thread.sender} (${thread.messageCount})`
  const leading = <Avatar size='sm' name={thread.sender} aria-hidden />
  const textMetadata = (
    <span className='tabular-nums'>{formatReceivedAt(thread.receivedAt, now)}</span>
  )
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
  onHide: () => void
}

/**
 * Email: the latest mail across the email accounts the viewer connected, read as them. Senders and
 * subjects only, never excerpts; the list scrolls past a handful of rows.
 */
export function EmailWidget({ organizationId, userId, connection, onHide }: EmailWidgetProps) {
  const email = useOrganizationHomeEmail(
    { organizationId, userId },
    { enabled: connection.connected }
  )
  if (isRefusedReadError(email.error, { includeSignedOut: false })) return null
  const data = readableData(email)
  const threads = data?.threads ?? []
  const now = Date.now()
  return (
    <AccountWidgetFrame
      label='Email'
      noun='email'
      connection={connection}
      onHide={onHide}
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
