'use client'

import { type ReactNode, useState } from 'react'
import { activityListClass, ActivityRow, Chip, EmptyLine, toast } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { DetailsPage } from '@/components/details-header/details-header'
import { toastError } from '@/lib/api/client/error-toast'
import type { MemberIntegration } from '@/lib/credential-groups/member-integrations'
import {
  credentialGroupGrantSpansSites,
  findCredentialGroupProviderFromProviderId,
} from '@/lib/credential-groups/providers'
import { liveSearchSavedMemberProvider } from '@/lib/knowledge/live/source-catalog'
import { AccountConnectionActions } from '@/app/o/[organizationId]/integrations/account-connection-actions'
import { AccountToolPermissionsContent } from '@/app/o/[organizationId]/integrations/accounts/[credentialId]/tool-permissions'
import { ConnectOAuthModal } from '@/app/workspace/[workspaceId]/components/connect-oauth-modal'
import { SavedSearchCredentialModal } from '@/app/workspace/[workspaceId]/integrations/components/saved-search-credential-modal'
import { SettingsField } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { BrandIcon } from '@/blocks/brand-icon'
import {
  useConnectOrganizationAccount,
  useReconnectPersonalOrganizationAccount,
} from '@/hooks/queries/organization-accounts'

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
    : integration.accounts.length === 1
      ? integration.accounts[0]
      : undefined
  const target = integration.connectionTarget
  const savedProvider = savedProviderIdFor(integration.provider)
  const [savedConnection, setSavedConnection] = useState<{
    providerId: 'jama-service-account' | 'flow-service-account'
    credentialId?: string
    displayName?: string
  } | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const empty = !integration.accounts.length
  const unavailableReason =
    empty && !accountId && !integration.managed && !integration.ready
      ? integration.availability
      : undefined
  const connectionPending = connect.isPending || reconnect.isPending
  /** Why Connect is unavailable: the organization's policy, the account limit, or a connection in flight. */
  const connectReason = !integration.ready
    ? (integration.availability ?? 'Not available')
    : !target
      ? empty
        ? 'Not available'
        : 'Account limit reached'
      : connectionPending
        ? 'Connecting…'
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

  const accountActions = (account: IntegrationAccount) => (
    <AccountConnectionActions
      key={account.credentialId}
      organizationId={organizationId}
      integrationName={integration.name}
      account={account}
      saved={Boolean(savedProvider)}
      onReconnect={() => handleReconnect(account)}
      canReconnect={integration.reconnectAccountIds.includes(account.credentialId)}
      connectionPending={connectionPending}
    />
  )

  return (
    <DetailsPage
      backHref={backHref}
      subject={{
        title: integration.name,
        detail: integration.description,
        leading: <BrandIcon icon={integration.icon} />,
      }}
    >
      {children}
      {integration.managed ? (
        <EmptyLine>Organization managed</EmptyLine>
      ) : (
        <SettingsSection
          label={accountId ? 'Account' : 'Accounts'}
          action={
            !accountId && (
              <Chip
                leftIcon={Plus}
                disabled={connectReason !== undefined}
                disabledReason={connectReason}
                onClick={handleConnect}
                aria-label={empty ? `Connect ${integration.name}` : undefined}
              >
                {empty ? 'Connect' : 'Add account'}
              </Chip>
            )
          }
        >
          {accountId && !selected ? (
            <EmptyLine>This account is no longer connected</EmptyLine>
          ) : empty ? (
            <EmptyLine>{unavailableReason ?? 'No account connected'}</EmptyLine>
          ) : selected ? (
            <div className='flex flex-col gap-4'>
              <div className='flex flex-wrap items-center justify-between gap-3'>
                <SettingsField
                  label={selected.status === 'needs_reauth' ? 'Reconnect needed' : 'Connected'}
                  breakAll
                >
                  {selected.displayName}
                </SettingsField>
                {accountActions(selected)}
              </div>
              {sitesOf(selected).length > 0 && (
                <SettingsField label='Sites'>
                  <ul className='flex flex-col gap-1'>
                    {sitesOf(selected).map((site) => (
                      <li key={site.url} className='text-sm break-all text-[var(--text-primary)]'>
                        {site.name}{' '}
                        <span className='text-[var(--text-muted)]'>{siteHost(site.url)}</span>
                      </li>
                    ))}
                  </ul>
                </SettingsField>
              )}
            </div>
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
