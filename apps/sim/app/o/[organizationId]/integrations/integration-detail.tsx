'use client'

import { type ReactNode, useState } from 'react'
import { activityListClass, ActivityRow, EmptyLine, toast } from '@sim/emcn'
import { Plus, RefreshCw, Unlink } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'
import type { SettingsAction } from '@/components/settings/settings-header'
import { toastError } from '@/lib/api/client/error-toast'
import type { MemberIntegration } from '@/lib/credential-groups/member-integrations'
import {
  credentialGroupGrantSpansSites,
  findCredentialGroupProviderFromProviderId,
} from '@/lib/credential-groups/providers'
import { liveSearchSavedMemberProvider } from '@/lib/knowledge/live/source-catalog'
import { AccountToolPermissionsContent } from '@/app/o/[organizationId]/integrations/accounts/[credentialId]/tool-permissions'
import { ConnectOAuthModal } from '@/app/workspace/[workspaceId]/components/connect-oauth-modal'
import { DisconnectConfirmModal } from '@/app/workspace/[workspaceId]/integrations/components/disconnect-confirm-modal'
import { SavedSearchCredentialModal } from '@/app/workspace/[workspaceId]/integrations/components/saved-search-credential-modal'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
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
  return count > 0 ? `${status} · ${count} ${count === 1 ? 'site' : 'sites'}` : status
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
  backHref,
  children,
}: IntegrationDetailProps) {
  const connect = useConnectOrganizationAccount()
  const reconnect = useReconnectPersonalOrganizationAccount()
  const onError = (error: Error) => toastError("Couldn't connect account", error)
  const selected = accountId
    ? integration.accounts.find((account) => account.credentialId === accountId)
    : undefined
  const target = integration.connectionTarget
  const savedProvider = savedProviderIdFor(integration.provider)
  const [savedConnection, setSavedConnection] = useState<{
    providerId: 'jama-service-account' | 'flow-service-account'
    credentialId?: string
    displayName?: string
  } | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const disconnectManaged = useDisconnectPersonalOrganizationAccount()
  const removeSaved = useRemovePersonalSearchCredential()
  const router = useRouter()
  const empty = !integration.accounts.length
  const unavailableReason =
    empty && !accountId && !integration.managed && !integration.ready
      ? integration.availability
      : undefined
  const disconnectPending = disconnectManaged.isPending || removeSaved.isPending
  const connectionPending = connect.isPending || reconnect.isPending || disconnectPending
  const pendingReason = disconnectPending ? 'Disconnecting…' : 'Connecting…'
  /** Why Connect is unavailable: the organization's policy, the account limit, or a connection in flight. */
  const connectReason = !integration.ready
    ? (integration.availability ?? 'Not available')
    : !target
      ? empty
        ? 'Not available'
        : 'Account limit reached'
      : connectionPending
        ? pendingReason
        : undefined

  const startConnection = () => {
    if (!target || 'savedProviderId' in target) return
    const message = integration.accounts.some(acceptsRepeatLogin)
      ? `${integration.name} access updated. If you don't see the account you expected, sign in to it with the provider first, then try again.`
      : `${integration.name} connected`
    connect.mutate(
      { organizationId, ...target },
      { onError, onSuccess: () => toast.success(message) }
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
    } else if (integration.consent) setReviewing(true)
    else startConnection()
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
      onError,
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
      variant: 'destructive',
      disabled: connectionPending,
      disabledReason: pendingReason,
      onSelect: () => setDisconnecting(true),
    },
  ]
  const disconnectSelected = async () => {
    if (!selected) return
    const body = { credentialId: selected.credentialId, organizationId }
    await (savedProvider ? removeSaved.mutateAsync(body) : disconnectManaged.mutateAsync(body))
    router.replace(backHref)
  }

  const connectAction: SettingsAction = {
    id: 'connect',
    label: 'Connect',
    icon: Plus,
    disabled: connectReason !== undefined,
    disabledReason: connectReason,
    onSelect: handleConnect,
  }

  return (
    <DetailsPage
      backHref={backHref}
      subject={
        selected && !integration.managed
          ? {
              title: selected.displayName,
              detail: `${integration.name} · ${accountSummary(selected)}`,
              leading: <BrandIcon icon={integration.icon} />,
              actions: accountActions(selected),
            }
          : {
              title: integration.name,
              detail: integration.description,
              leading: <BrandIcon icon={integration.icon} />,
              actions: integration.managed || accountId ? undefined : [connectAction],
            }
      }
    >
      {children}
      {integration.managed ? (
        <EmptyLine>Organization managed</EmptyLine>
      ) : accountId && !selected ? (
        <EmptyLine>This account is no longer connected</EmptyLine>
      ) : selected ? (
        sitesOf(selected).length > 0 && (
          <SettingsSection label='Sites'>
            <ul className='flex flex-col gap-1'>
              {sitesOf(selected).map((site) => (
                <li key={site.url} className='text-sm break-all text-[var(--text-primary)]'>
                  {site.name} <span className='text-[var(--text-muted)]'>{siteHost(site.url)}</span>
                </li>
              ))}
            </ul>
          </SettingsSection>
        )
      ) : (
        <SettingsSection label='Accounts'>
          {empty ? (
            <EmptyLine>{unavailableReason ?? 'No account connected'}</EmptyLine>
          ) : (
            <ul className={activityListClass}>
              {integration.accounts.map((account) => (
                <ActivityRow
                  key={account.credentialId}
                  title={account.displayName}
                  detail={accountSummary(account)}
                  href={accountHref(account.credentialId)}
                  aria-label={`Open ${account.displayName} account`}
                />
              ))}
            </ul>
          )}
        </SettingsSection>
      )}
      {selected && integration.permissionAccountIds.includes(selected.credentialId) && (
        <AccountToolPermissionsContent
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
      {integration.consent && (
        <ConnectOAuthModal
          mode='reauthorize'
          open={reviewing}
          onOpenChange={setReviewing}
          providerId={integration.consent.providerId}
          requiredScopes={integration.consent.scopes}
          serviceName={integration.name}
          serviceIcon={integration.icon}
          onConnect={startConnection}
        />
      )}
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
