'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow, EmptyLine, toast } from '@sim/emcn'
import { Plus, RefreshCw, Unlink } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { SettingsAction } from '@/components/settings/settings-header'
import { toastError } from '@/lib/api/client/error-toast'
import { countLabel } from '@/lib/core/utils/count-label'
import type { MemberIntegration } from '@/lib/credential-groups/member-integrations'
import {
  credentialGroupGrantSpansSites,
  findCredentialGroupProviderFromProviderId,
} from '@/lib/credential-groups/providers'
import { liveSearchSavedMemberProvider } from '@/lib/knowledge/live/source-catalog'
import { AccountToolPermissions } from '@/app/o/[organizationId]/integrations/tool-permissions'
import { useConnectReview } from '@/app/o/[organizationId]/integrations/use-connect-review'
import { DisconnectConfirmModal } from '@/app/workspace/[workspaceId]/integrations/components/disconnect-confirm-modal'
import { IntegrationSection } from '@/app/workspace/[workspaceId]/integrations/components/integration-section'
import { SavedSearchCredentialModal } from '@/app/workspace/[workspaceId]/integrations/components/saved-search-credential-modal'
import { BrandIcon } from '@/blocks/brand-icon'
import {
  useConnectOrganizationAccount,
  useDisconnectPersonalOrganizationAccount,
  useReconnectPersonalOrganizationAccount,
} from '@/hooks/queries/organization-accounts'
import { useRemovePersonalSearchCredential } from '@/hooks/queries/personal-search-integrations'

interface IntegrationDetailProps {
  organizationId: string
  integration: MemberIntegration
  accountId: string | null
  accountHref: (accountId: string) => string
  /** Whether the Search policies that decide availability are still loading. */
  availabilityPending: boolean
  /** Where Back goes: the account's integration, or the list. */
  backHref: string
  children?: ReactNode
}

type IntegrationAccount = MemberIntegration['accounts'][number]

/** Sites recorded for an account whose one grant reaches several, such as Confluence or Jira. */
function sitesOf(account: IntegrationAccount) {
  return 'sites' in account ? account.sites : []
}

function siteHost(url: string) {
  return url.replace(/^https:\/\//, '')
}

function accountSummary(account: IntegrationAccount) {
  const status = account.status === 'needs_reauth' ? 'Reconnect needed' : 'Connected'
  const count = sitesOf(account).length
  return count > 0 ? `${status} · ${countLabel(count, 'site')}` : status
}

function savedProviderIdFor(provider: string) {
  const providerId = liveSearchSavedMemberProvider(provider)
  return providerId === 'jama-service-account' || providerId === 'flow-service-account'
    ? providerId
    : null
}

/** Whether repeating an already connected login succeeds, refreshing that account and its sites. */
function acceptsRepeatLogin(account: IntegrationAccount) {
  if (!('providerId' in account)) return false
  const provider = findCredentialGroupProviderFromProviderId(account.providerId)
  return provider !== null && credentialGroupGrantSpansSites(provider)
}

/** One integration's accounts with their connection actions, or the selected account with its permissions. */
export function IntegrationDetail({
  organizationId,
  integration,
  accountId,
  accountHref,
  availabilityPending,
  backHref,
  children,
}: IntegrationDetailProps) {
  const connect = useConnectOrganizationAccount()
  const reconnect = useReconnectPersonalOrganizationAccount()
  const [disconnecting, setDisconnecting] = useState(false)
  /** The account being disconnected, kept on screen until Back replaces the page. */
  const [leaving, setLeaving] = useState<IntegrationAccount | null>(null)
  const autoSelected = !accountId && !integration.managed && integration.accounts.length === 1
  const listed = accountId
    ? integration.accounts.find((account) => account.credentialId === accountId)
    : autoSelected
      ? integration.accounts[0]
      : undefined
  const selected = listed ?? leaving ?? undefined
  const target = integration.connectionTarget
  const savedProvider = savedProviderIdFor(integration.provider)
  const [savedConnection, setSavedConnection] = useState<{
    providerId: 'jama-service-account' | 'flow-service-account'
    credentialId?: string
    displayName?: string
  } | null>(null)
  const { requestConnect, reviewModal } = useConnectReview()
  const disconnectManaged = useDisconnectPersonalOrganizationAccount()
  const removeSaved = useRemovePersonalSearchCredential()
  const router = useRouter()
  const empty = !integration.accounts.length
  const disconnectPending = disconnectManaged.isPending || removeSaved.isPending
  const connectionPending = connect.isPending || reconnect.isPending || disconnectPending
  const pendingReason = disconnectPending ? 'Disconnecting…' : 'Connecting…'
  /** Connect is left out when there is nothing useful to say about why it can't be used. */
  const connectHidden = integration.ready
    ? !target && empty
    : !integration.availability && !availabilityPending
  /** Why Connect is unavailable: the organization's policy, the account limit, or a connection in flight. */
  const connectReason = !integration.ready
    ? (integration.availability ?? 'Checking access…')
    : !target
      ? 'Account limit reached'
      : connectionPending
        ? pendingReason
        : undefined

  const startConnection = () => {
    if (!target || 'savedProviderId' in target) return
    const repeatLogin = integration.accounts.some(acceptsRepeatLogin)
    connect.mutate(
      { organizationId, ...target },
      {
        onError: (error) => toastError("Couldn't connect account", error),
        onSuccess: () =>
          toast.success(
            repeatLogin ? `${integration.name} access updated` : `${integration.name} connected`
          ),
      }
    )
  }
  /**
   * A saved credential opens its own form and an OAuth option its access review first; an MCP
   * server starts at once.
   */
  const handleConnect = () => {
    if (!target) return
    if ('savedProviderId' in target) {
      if (savedProvider) setSavedConnection({ providerId: savedProvider })
    } else
      requestConnect({
        name: integration.name,
        icon: integration.icon,
        consent: integration.consent,
        onConnect: startConnection,
      })
  }
  const handleReconnect = (account: IntegrationAccount) => {
    if (savedProvider) {
      setSavedConnection({
        providerId: savedProvider,
        credentialId: account.credentialId,
        displayName: account.displayName,
      })
      return
    }
    reconnect.mutate(account.credentialId, {
      onError: (error) => toastError(`Couldn't reconnect ${account.displayName}`, error),
      onSuccess: () => toast.success(`${integration.name} reconnected`),
    })
  }

  const accountActions = (account: IntegrationAccount): SettingsAction[] => [
    ...(integration.reconnectAccountIds.includes(account.credentialId)
      ? [
          {
            id: 'reconnect',
            label: 'Reconnect',
            icon: RefreshCw,
            disabled: connectionPending,
            disabledReason: pendingReason,
            onSelect: () => handleReconnect(account),
          },
        ]
      : []),
    {
      id: 'delete',
      label: 'Disconnect',
      icon: Unlink,
      destructive: true,
      disabled: connectionPending,
      disabledReason: pendingReason,
      onSelect: () => setDisconnecting(true),
    },
  ]
  const disconnectSelected = async () => {
    if (!selected) return
    const body = { credentialId: selected.credentialId, organizationId }
    setLeaving(selected)
    try {
      await (savedProvider ? removeSaved.mutateAsync(body) : disconnectManaged.mutateAsync(body))
    } catch (error) {
      setLeaving(null)
      throw error
    }
    router.replace(backHref)
  }

  const connectActions: SettingsAction[] = connectHidden
    ? []
    : [
        {
          id: 'connect',
          label: 'Connect',
          icon: Plus,
          disabled: connectReason !== undefined,
          disabledReason: connectReason,
          onSelect: handleConnect,
        },
      ]

  return (
    <DetailsPage
      backHref={backHref}
      subject={
        selected && !integration.managed
          ? {
              title: selected.displayName,
              detail: `${integration.name} · ${(!integration.ready && integration.availability) || accountSummary(selected)}`,
              leading: <BrandIcon icon={integration.icon} />,
              actions: autoSelected
                ? [...accountActions(selected), ...(target ? connectActions : [])]
                : accountActions(selected),
            }
          : {
              title: integration.name,
              detail: integration.description,
              leading: <BrandIcon icon={integration.icon} />,
              actions: integration.managed || accountId ? undefined : connectActions,
            }
      }
    >
      {children}
      {integration.managed ? (
        <EmptyLine>Organization managed</EmptyLine>
      ) : accountId && !selected ? (
        <EmptyState inset='none' title='Account not found' />
      ) : selected ? (
        sitesOf(selected).length > 0 && (
          <IntegrationSection label='Sites'>
            {sitesOf(selected).map((site) => (
              <ActivityRow key={site.url} readOnly title={site.name} detail={siteHost(site.url)} />
            ))}
          </IntegrationSection>
        )
      ) : empty ? (
        <EmptyLine>
          {(!integration.ready && integration.availability) || 'No account connected'}
        </EmptyLine>
      ) : (
        <IntegrationSection label='Connected'>
          {integration.accounts.map((account) => (
            <ActivityRow
              key={account.credentialId}
              leading={<BrandIcon icon={integration.icon} />}
              title={account.displayName}
              detail={accountSummary(account)}
              href={accountHref(account.credentialId)}
              aria-label={`Open ${account.displayName} account`}
            />
          ))}
        </IntegrationSection>
      )}
      {selected && integration.permissionAccountIds.includes(selected.credentialId) && (
        <AccountToolPermissions
          key={selected.credentialId}
          organizationId={organizationId}
          credentialId={selected.credentialId}
        />
      )}
      {selected && (
        <DisconnectConfirmModal
          open={disconnecting}
          onOpenChange={setDisconnecting}
          name={selected.displayName}
          onConfirm={disconnectSelected}
        />
      )}
      {reviewModal}
      {savedConnection && (
        <SavedSearchCredentialModal
          organizationId={organizationId}
          connection={savedConnection}
          onClose={() => setSavedConnection(null)}
          onCreated={() => setSavedConnection(null)}
        />
      )}
    </DetailsPage>
  )
}
