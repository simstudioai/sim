'use client'

import type { ReactNode } from 'react'
import { Chip, Skeleton, toast } from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'
import { ApiClientError } from '@/lib/api/client/errors'
import type { HomeWidgetAccount } from '@/lib/api/contracts/organization-home'
import { memberIntegrationEntries } from '@/lib/credential-groups/member-integrations'
import {
  type CredentialGroupProvider,
  findCredentialGroupProviderFromProviderId,
  getCredentialGroupProviderService,
} from '@/lib/credential-groups/providers'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { useSearchIntegrations } from '@/ee/sim-search/hooks/search-integrations'
import {
  useConnectOrganizationAccount,
  useOrganizationAccounts,
  useReconnectPersonalOrganizationAccount,
} from '@/hooks/queries/organization-accounts'

/** The account widgets, and the providers whose accounts each one reads. */
const ACCOUNT_WIDGET_PROVIDERS = {
  Email: ['gmail', 'outlook'],
  Calendar: ['google-calendar', 'outlook'],
} as const satisfies Record<string, readonly CredentialGroupProvider[]>

export type AccountWidget = keyof typeof ACCOUNT_WIDGET_PROVIDERS

interface ConnectTarget {
  provider: CredentialGroupProvider
  optionId: string
  name: string
}

/** How the viewer can use one account widget: the apps they may connect, and whether they have. */
export interface AccountWidgetConnection {
  targets: ConnectTarget[]
  /** The viewer's own accounts this widget reads, by credential. */
  credentialIds: string[]
  connected: boolean
}

/**
 * What the viewer may connect for each account widget, from the same inventory and Search
 * approvals the Integrations page reads, so a widget offers only what that page would. Null while
 * `enabled` is false, while either is unknown, or where the organization cannot offer connected
 * accounts to this viewer; the server still checks every read on its own.
 */
export function useAccountWidgetConnections(
  enabled: boolean
): Record<AccountWidget, AccountWidgetConnection> | null {
  const { organization, viewer, connectedAccountsAvailable, searchAccess } =
    useOrganizationContext()
  const eligible =
    enabled &&
    connectedAccountsAvailable &&
    viewer.canConnectSearchIntegrations &&
    searchAccess.memberScoped
  const inventory = useOrganizationAccounts(eligible ? organization.id : undefined)
  const policies = useSearchIntegrations(organization.id, { enabled: eligible })
  if (!eligible || !inventory.data || policies.isPending) return null
  const data = inventory.data
  const optionProviders = new Map(
    (data.credentialGroup?.options ?? []).map((option) => [option.id, option.provider] as const)
  )
  const entries = memberIntegrationEntries(data, policies.data)
  const connectionFor = (providers: readonly CredentialGroupProvider[]) => {
    const targets = new Map<CredentialGroupProvider, ConnectTarget>()
    for (const entry of entries) {
      const target = entry.connectionTarget
      if (!entry.ready || !target || !('optionId' in target)) continue
      const provider = optionProviders.get(target.optionId)
      if (provider && providers.includes(provider) && !targets.has(provider))
        targets.set(provider, {
          provider,
          optionId: target.optionId,
          name: getCredentialGroupProviderService(provider).name,
        })
    }
    const credentialIds = (data.viewerAccounts ?? []).flatMap((account) => {
      const provider = findCredentialGroupProviderFromProviderId(account.providerId)
      return provider !== null && providers.includes(provider) ? [account.credentialId] : []
    })
    return { targets: [...targets.values()], credentialIds, connected: credentialIds.length > 0 }
  }
  return {
    Email: connectionFor(ACCOUNT_WIDGET_PROVIDERS.Email),
    Calendar: connectionFor(ACCOUNT_WIDGET_PROVIDERS.Calendar),
  }
}

/** Whether a widget read was refused outright, which hides the widget rather than failing it. */
export function isRefused(error: unknown) {
  return error instanceof ApiClientError && [403, 404].includes(error.status)
}

interface WidgetMessageProps {
  children: ReactNode
  action?: ReactNode
}

/** One centered line in a widget's body, with an optional action under it. */
export function WidgetMessage({ children, action }: WidgetMessageProps) {
  return (
    <div className='flex h-full flex-col items-center justify-center gap-2 px-4 text-center'>
      <p className='text-caption text-[var(--text-muted)]'>{children}</p>
      {action && <div className='flex flex-wrap justify-center gap-1'>{action}</div>}
    </div>
  )
}

/** The skeleton rows a widget shows while its first read is in flight. */
export function WidgetRowsLoading() {
  return (
    <div aria-busy='true' className='flex flex-col gap-1 px-2'>
      <span className='sr-only'>Loading</span>
      {[0, 1, 2, 3].map((row) => (
        <div key={row} className='flex h-11 flex-col justify-center gap-1.5'>
          <Skeleton className='h-3 w-1/3' />
          <Skeleton className='h-3 w-2/3' />
        </div>
      ))}
    </div>
  )
}

interface ConnectAccountsProps {
  noun: string
  targets: readonly ConnectTarget[]
}

/** The widget's body before the viewer connected an account it reads: one button per app. */
export function ConnectAccounts({ noun, targets }: ConnectAccountsProps) {
  const { organization } = useOrganizationContext()
  const connect = useConnectOrganizationAccount()
  return (
    <WidgetMessage
      action={targets.map((target) => (
        <Chip
          key={target.optionId}
          variant='border'
          disabled={connect.isPending}
          onClick={() =>
            connect.mutate(
              { organizationId: organization.id, optionId: target.optionId },
              { onError: (error) => toast.error(error.message) }
            )
          }
        >
          Connect {target.name}
        </Chip>
      ))}
    >
      Connect your {noun} to see it here.
    </WidgetMessage>
  )
}

type AccountsState = 'ready' | 'needs_reauth' | 'not_offered' | 'unavailable' | 'empty'

/** What a read's accounts add up to: any account read shows its rows, and the rest are noted. */
export function accountsState(accounts: readonly HomeWidgetAccount[]): AccountsState {
  const states = new Set(accounts.map((account) => account.state))
  if (states.has('ready')) return 'ready'
  if (states.has('unavailable')) return 'unavailable'
  if (states.has('needs_reauth')) return 'needs_reauth'
  if (states.size > 0) return 'not_offered'
  return 'empty'
}

interface AccountsMessageProps {
  noun: string
  accounts: readonly HomeWidgetAccount[]
  state: Exclude<AccountsState, 'ready' | 'empty'>
  onRetry: () => void
}

/** The widget's body when no account could be read. */
export function AccountsMessage({ noun, accounts, state, onRetry }: AccountsMessageProps) {
  const reconnect = useReconnectPersonalOrganizationAccount()
  if (state === 'unavailable')
    return (
      <WidgetMessage
        action={
          <Chip leftIcon={RefreshCw} onClick={onRetry}>
            Retry
          </Chip>
        }
      >
        Your {noun} could not load.
      </WidgetMessage>
    )
  if (state === 'not_offered')
    return <WidgetMessage>Your organization does not allow your {noun} here.</WidgetMessage>
  const stale = accounts.filter((account) => account.state === 'needs_reauth')
  return (
    <WidgetMessage
      action={stale.map((account) => (
        <Chip
          key={account.credentialId}
          variant='border'
          disabled={reconnect.isPending}
          onClick={() =>
            reconnect.mutate(account.credentialId, {
              onError: (error) => toast.error(error.message),
            })
          }
        >
          {stale.length > 1 ? `Reconnect ${account.displayName}` : 'Reconnect'}
        </Chip>
      ))}
    >
      Reconnect your {noun} to keep it up to date here.
    </WidgetMessage>
  )
}

const ACCOUNT_NOTES: Partial<Record<HomeWidgetAccount['state'], string>> = {
  needs_reauth: 'needs reconnecting',
  unavailable: 'could not be reached',
  not_offered: 'is not allowed here',
  not_read: 'is not shown: Home reads a few accounts at most',
}

/** One muted line for each account that added nothing to a read that otherwise worked. */
export function AccountNotes({ accounts }: { accounts: readonly HomeWidgetAccount[] }) {
  const notes = accounts.flatMap((account) => {
    const note = ACCOUNT_NOTES[account.state]
    return note ? [{ id: account.credentialId, text: `${account.displayName} ${note}` }] : []
  })
  if (notes.length === 0) return null
  return (
    <ul className='flex flex-col px-2 pb-1'>
      {notes.map((note) => (
        <li key={note.id} className='truncate text-caption text-[var(--text-muted)]'>
          {note.text}
        </li>
      ))}
    </ul>
  )
}
