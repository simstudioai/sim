'use client'

import { OverflowText } from '@sim/emcn'
import type { OrganizationHomeEmail } from '@/lib/api/contracts/organization-home'
import {
  AccountNotes,
  AccountsMessage,
  accountsState,
  type AccountWidgetConnection,
  ConnectAccounts,
  isRefused,
  WidgetMessage,
  WidgetRowsLoading,
} from '@/app/o/[organizationId]/home/components/home-widgets/account-widget'
import { Widget } from '@/app/o/[organizationId]/home/components/home-widgets/widget'
import { useOrganizationHomeEmail } from '@/hooks/queries/organization-home'

const DAY_MS = 24 * 60 * 60 * 1000

/** Today's mail by its time, this week's by its weekday, older mail by its date. */
function receivedLabel(receivedAt: string, now: number) {
  const instant = new Date(receivedAt)
  const sameDay = new Date(now).toDateString() === instant.toDateString()
  if (sameDay) return instant.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (now - instant.getTime() < 6 * DAY_MS)
    return instant.toLocaleDateString(undefined, { weekday: 'short' })
  return instant.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function ThreadRow({
  thread,
  now,
}: {
  thread: OrganizationHomeEmail['threads'][number]
  now: number
}) {
  return (
    <li>
      <a
        href={thread.url.startsWith('https://') ? thread.url : undefined}
        target='_blank'
        rel='noopener noreferrer'
        className='flex min-w-0 flex-col gap-0.5 rounded-lg px-2 py-1.5 focus-visible:bg-[var(--surface-hover)] focus-visible:outline-none hover-hover:bg-[var(--surface-hover)]'
      >
        <span className='flex min-w-0 items-baseline gap-2'>
          <OverflowText
            label={thread.sender}
            className='min-w-0 flex-1 text-sm text-[var(--text-primary)]'
          />
          {thread.messageCount !== undefined && (
            <span className='shrink-0 text-caption text-[var(--text-muted)] tabular-nums'>
              {thread.messageCount}
            </span>
          )}
          <span className='shrink-0 text-caption text-[var(--text-muted)] tabular-nums'>
            {receivedLabel(thread.receivedAt, now)}
          </span>
        </span>
        <OverflowText
          label={thread.subject}
          className='text-caption text-[var(--text-secondary)]'
        />
      </a>
    </li>
  )
}

interface EmailWidgetProps {
  organizationId: string
  connection: AccountWidgetConnection
}

/** Email: the latest mail across the email accounts the viewer connected, read as them. */
export function EmailWidget({ organizationId, connection }: EmailWidgetProps) {
  const email = useOrganizationHomeEmail(organizationId, { enabled: connection.connected })
  if (isRefused(email.error)) return null
  const retry = () => void email.refetch()
  const body = () => {
    if (!connection.connected) return <ConnectAccounts noun='email' targets={connection.targets} />
    if (email.isPending) return <WidgetRowsLoading />
    if (email.isError)
      return <AccountsMessage noun='email' accounts={[]} state='unavailable' onRetry={retry} />
    const { accounts, threads } = email.data
    const state = accountsState(accounts)
    if (state === 'empty') return <ConnectAccounts noun='email' targets={connection.targets} />
    if (state !== 'ready')
      return <AccountsMessage noun='email' accounts={accounts} state={state} onRetry={retry} />
    const now = Date.now()
    return (
      <div className='h-full overflow-y-auto'>
        <AccountNotes accounts={accounts} />
        {threads.length === 0 ? (
          <WidgetMessage>No mail in your inbox</WidgetMessage>
        ) : (
          <ul className='flex flex-col'>
            {threads.map((thread) => (
              <ThreadRow key={`${thread.credentialId}:${thread.id}`} thread={thread} now={now} />
            ))}
          </ul>
        )}
      </div>
    )
  }
  return <Widget label='Email'>{body()}</Widget>
}
