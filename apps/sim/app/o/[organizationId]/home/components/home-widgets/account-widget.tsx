'use client'

import type { ReactNode } from 'react'
import {
  Chip,
  ChipDropdown,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  MenuActionItems,
  OverflowText,
  RowActionsTrigger,
} from '@sim/emcn'
import { EyeOff, Plus, RefreshCw } from '@sim/emcn/icons'
import { ResourceLoadError } from '@/components/resource-states'
import { toastError } from '@/lib/api/client/error-toast'
import type { HomeWidgetAccount } from '@/lib/api/contracts/organization-home'
import {
  type MemberIntegration,
  memberIntegrationEntries,
} from '@/lib/credential-groups/member-integrations'
import {
  type CredentialGroupProvider,
  findCredentialGroupProviderFromProviderId,
  getCredentialGroupProviderService,
} from '@/lib/credential-groups/providers'
import { HOME_WIDGET_ACCOUNT_LIMIT } from '@/lib/organizations/home/limits'
import { Widget } from '@/app/o/[organizationId]/home/components/home-widgets/widget'
import { useConnectReview } from '@/app/o/[organizationId]/integrations/use-connect-review'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  useConnectOrganizationAccount,
  useOrganizationAccounts,
  useReconnectPersonalOrganizationAccount,
} from '@/hooks/queries/organization-accounts'
import { useSearchIntegrations } from '@/hooks/queries/search-integrations'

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
  icon: MemberIntegration['icon']
  /** What the connection asks the provider for, reviewed before it starts, as on Connect. */
  consent: MemberIntegration['consent']
}

/** How the viewer can use one account widget: the apps they may connect, and whether they have. */
export interface AccountWidgetConnection {
  targets: ConnectTarget[]
  /** The viewer's own accounts this widget reads, by credential. */
  credentialIds: string[]
  /** The providers of those accounts, for the mark beside the widget's title. */
  providers: CredentialGroupProvider[]
  /**
   * Those accounts the viewer may reconnect themself, as Integrations offers: one whose
   * connection option the organization removed would be refused.
   */
  reconnectIds: ReadonlySet<string>
  connected: boolean
}

/**
 * What the viewer may connect for each account widget, from the same inventory and Search
 * approvals the Integrations page reads, narrowed to the providers the viewer's permission group
 * lets the assistant use (`assistantProviders`). The server reads an account only under both, so
 * a widget never offers an app whose reads it would refuse. Null while `enabled` is false, while
 * either is unknown, or where the organization cannot offer connected accounts to this viewer;
 * the server still checks every read on its own.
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
  const reconnectIds = new Set(entries.flatMap((entry) => entry.reconnectAccountIds))
  const connectionFor = (widgetProviders: readonly CredentialGroupProvider[]) => {
    const providers = widgetProviders.filter((provider) =>
      data.assistantProviders.includes(provider)
    )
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
          icon: entry.icon,
          consent: entry.consent,
        })
    }
    const owned = (data.viewerAccounts ?? []).flatMap((account) => {
      const provider = findCredentialGroupProviderFromProviderId(account.providerId)
      return provider !== null && providers.includes(provider)
        ? [{ credentialId: account.credentialId, provider }]
        : []
    })
    return {
      targets: [...targets.values()],
      credentialIds: owned.map((account) => account.credentialId),
      providers: [...new Set(owned.map((account) => account.provider))],
      reconnectIds,
      connected: owned.length > 0,
    }
  }
  return {
    Email: connectionFor(ACCOUNT_WIDGET_PROVIDERS.Email),
    Calendar: connectionFor(ACCOUNT_WIDGET_PROVIDERS.Calendar),
  }
}

type AccountsState = 'ready' | 'needs_reauth' | 'not_offered' | 'unavailable' | 'empty'

/** What a read's accounts add up to: any account read shows its rows, and the rest are noted. */
function accountsState(accounts: readonly HomeWidgetAccount[]): AccountsState {
  const states = new Set(accounts.map((account) => account.state))
  if (states.has('ready')) return 'ready'
  if (states.has('unavailable')) return 'unavailable'
  if (states.has('needs_reauth')) return 'needs_reauth'
  if (states.size > 0) return 'not_offered'
  return 'empty'
}

const ACCOUNT_NOTES: Partial<Record<HomeWidgetAccount['state'], string>> = {
  needs_reauth: 'needs reconnecting',
  unavailable: "couldn't be reached",
  not_offered: 'is not allowed here',
  not_read: `isn't shown: Home reads up to ${HOME_WIDGET_ACCOUNT_LIMIT} accounts`,
}

interface ReconnectChipProps {
  account: HomeWidgetAccount
  /** Names the account when the widget offers more than one Reconnect. */
  named: boolean
}

/** The visible Reconnect for an account whose access lapsed. */
function ReconnectChip({ account, named }: ReconnectChipProps) {
  const reconnect = useReconnectPersonalOrganizationAccount()
  return (
    <Chip
      leftIcon={RefreshCw}
      disabled={reconnect.isPending}
      onClick={() =>
        reconnect.mutate(account.credentialId, {
          onError: (error) => toastError(`Couldn't reconnect ${account.displayName}`, error),
        })
      }
    >
      {reconnect.isPending
        ? 'Reconnecting…'
        : named
          ? `Reconnect ${account.displayName}`
          : 'Reconnect'}
    </Chip>
  )
}

interface AccountNotesProps {
  accounts: readonly HomeWidgetAccount[]
  reconnectIds: ReadonlySet<string>
}

/**
 * One muted line for each account that added nothing to a read that otherwise worked, with
 * Reconnect beside an account whose access lapsed.
 */
function AccountNotes({ accounts, reconnectIds }: AccountNotesProps) {
  const notes = accounts.flatMap((account) => {
    const note = ACCOUNT_NOTES[account.state]
    return note ? [{ account, text: `${account.displayName} ${note}` }] : []
  })
  if (notes.length === 0) return null
  return (
    <ul className='m-0 flex flex-col p-0 pl-2'>
      {notes.map(({ account, text }) => (
        <li
          key={account.credentialId}
          className='flex min-h-7.5 list-none items-center justify-between gap-2'
        >
          <OverflowText label={text} className='text-caption text-[var(--text-muted)]' />
          {account.state === 'needs_reauth' && reconnectIds.has(account.credentialId) && (
            <ReconnectChip account={account} named={false} />
          )}
        </li>
      ))}
    </ul>
  )
}

interface ConnectActionProps {
  targets: readonly ConnectTarget[]
}

/**
 * Connect in the header: the one app straight away, or a Connect picker of them. An OAuth app
 * opens the same access review organization Connect shows before the provider.
 */
function ConnectAction({ targets }: ConnectActionProps) {
  const { organization } = useOrganizationContext()
  const connect = useConnectOrganizationAccount()
  const { requestConnect, reviewModal } = useConnectReview()
  if (targets.length === 0) return null
  const run = (target: ConnectTarget) =>
    requestConnect({
      ...target,
      onConnect: () =>
        connect.mutate(
          { organizationId: organization.id, optionId: target.optionId },
          { onError: (error) => toastError(`Couldn't connect ${target.name}`, error) }
        ),
    })
  return (
    <>
      {targets.length === 1 ? (
        <Chip leftIcon={Plus} disabled={connect.isPending} onClick={() => run(targets[0])}>
          {connect.isPending ? 'Connecting…' : `Connect ${targets[0].name}`}
        </Chip>
      ) : (
        <ChipDropdown
          leftIcon={Plus}
          placeholder='Connect'
          showSelectedCheck={false}
          disabled={connect.isPending}
          options={targets.map((target) => ({ value: target.optionId, label: target.name }))}
          onChange={(optionId) => {
            const target = targets.find((candidate) => candidate.optionId === optionId)
            if (target) run(target)
          }}
          matchTriggerWidth={false}
        />
      )}
      {reviewModal}
    </>
  )
}

/** "Gmail or Outlook": the apps a widget can connect, for its one-line connect state. */
function appNames(targets: readonly ConnectTarget[]) {
  const names = targets.map((target) => target.name)
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
}

interface AccountWidgetRead {
  isPending: boolean
  isError: boolean
  isRetrying: boolean
  accounts: readonly HomeWidgetAccount[] | undefined
  refetch: () => void
}

interface AccountWidgetFrameProps {
  label: AccountWidget
  /** The widget's subject in its one-line states: "email", "calendar". */
  noun: string
  connection: AccountWidgetConnection
  read: AccountWidgetRead
  /** Controls shown once a read worked or failed, before the `⋯` (a calendar's day paging). */
  toolbar?: ReactNode
  /** Extra items in the header's `⋯` once a read worked (Change calendar). */
  menuItems?: ReactNode
  onMenuOpenChange?: (open: boolean) => void
  /** The one muted line when a read worked but found nothing. */
  emptyLabel: string
  /** Hides this widget from Home, the first item in its `⋯`. */
  onHide: () => void
  /** The content once a read worked; null or empty shows `emptyLabel`. */
  children: ReactNode
}

/**
 * The frame both account widgets share: the provider's mark before the title, then one muted line
 * for every state but the content (connect, not allowed, reconnect), with the action that state
 * calls for (Connect, Reconnect) in the header rather than in the line. The header's `⋯` always
 * offers Hide, then the widget's own items once a read worked. A failed read, or an account whose
 * provider could not be reached, is the shared load error with its own Try again. Until the first
 * read settles only the header shows.
 */
export function AccountWidgetFrame({
  label,
  noun,
  connection,
  read,
  toolbar,
  menuItems,
  onMenuOpenChange,
  emptyLabel,
  onHide,
  children,
}: AccountWidgetFrameProps) {
  const state: AccountsState | 'pending' = !connection.connected
    ? 'empty'
    : read.isPending
      ? 'pending'
      : read.accounts
        ? accountsState(read.accounts)
        : 'unavailable'
  const accounts = read.accounts ?? []
  const ready = state === 'ready'
  const lapsed =
    state === 'needs_reauth'
      ? accounts.filter(
          (account) =>
            account.state === 'needs_reauth' && connection.reconnectIds.has(account.credentialId)
        )
      : []
  const menu = (
    <DropdownMenu onOpenChange={ready ? onMenuOpenChange : undefined}>
      <DropdownMenuTrigger asChild>
        <RowActionsTrigger aria-label={`Actions for ${label}`} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' width='menu' className='max-h-80 overflow-y-auto'>
        <MenuActionItems actions={[{ label: `Hide ${noun}`, icon: EyeOff, onSelect: onHide }]} />
        {ready && menuItems && (
          <>
            <DropdownMenuSeparator />
            {menuItems}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const action = (
    <div className='flex items-center gap-1'>
      {state === 'empty' && <ConnectAction targets={connection.targets} />}
      {lapsed.map((account) => (
        <ReconnectChip key={account.credentialId} account={account} named={lapsed.length > 1} />
      ))}
      {(ready || state === 'unavailable') && toolbar}
      {menu}
    </div>
  )
  const line = {
    pending: null,
    empty: `Connect ${appNames(connection.targets) || `your ${noun}`} to see your ${noun} here`,
    unavailable: null,
    not_offered: `Your organization does not allow your ${noun} here`,
    needs_reauth: lapsed.length
      ? `Reconnect your ${noun} to keep it up to date here`
      : `Ask an organization admin to turn your ${noun} back on`,
    ready: emptyLabel,
  }[state]
  const Mark =
    connection.providers.length === 1
      ? getCredentialGroupProviderService(connection.providers[0]).icon
      : null
  return (
    <div className='flex min-w-0 flex-col gap-1'>
      <Widget
        label={
          <span className='flex min-w-0 items-center gap-2'>
            {Mark && <Mark className='size-4 shrink-0' />}
            <OverflowText label={label} />
          </span>
        }
        action={action}
        empty={line}
      >
        {ready && children}
        {connection.connected && (read.isError || state === 'unavailable') && (
          <ResourceLoadError
            message={`Couldn't load ${noun}`}
            onRetry={read.refetch}
            isRetrying={read.isRetrying}
          />
        )}
      </Widget>
      {ready && <AccountNotes accounts={accounts} reconnectIds={connection.reconnectIds} />}
    </div>
  )
}
