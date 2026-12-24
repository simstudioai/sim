'use client'

import { type ReactNode, useState } from 'react'
import { Chip, toast } from '@sim/emcn'
import type { MemberIntegration } from '@/lib/credential-groups/member-integrations'
import {
  credentialGroupGrantSpansSites,
  findCredentialGroupProviderFromProviderId,
} from '@/lib/credential-groups/providers'
import { liveSearchSavedMemberProvider } from '@/lib/knowledge/live/source-catalog'
import { AccountConnectionActions } from '@/app/o/[organizationId]/integrations/account-connection-actions'
import { AccountToolPermissionsContent } from '@/app/o/[organizationId]/integrations/accounts/[credentialId]/tool-permissions'
import { SearchSourceAccess } from '@/app/o/[organizationId]/integrations/search-source-access'
import {
  CredentialDetailHeading,
  CredentialDetailLayout,
} from '@/app/workspace/[workspaceId]/components/credential-detail'
import { IntegrationTile } from '@/app/workspace/[workspaceId]/integrations/components/integrations-showcase'
import { SavedSearchCredentialModal } from '@/app/workspace/[workspaceId]/integrations/components/saved-search-credential-modal'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsField } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  useConnectOrganizationAccount,
  useReconnectPersonalOrganizationAccount,
} from '@/hooks/queries/organization-accounts'

interface IntegrationDetailProps {
  organizationId: string
  integration: MemberIntegration
  accountId: string | null
  accountHref: (accountId: string) => string
  back: ReactNode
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
  back,
  children,
}: IntegrationDetailProps) {
  const connect = useConnectOrganizationAccount()
  const reconnect = useReconnectPersonalOrganizationAccount()
  const onError = (error: Error) => toast.error(error.message)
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
  const empty = !integration.accounts.length
  const unavailableReason =
    empty &&
    !accountId &&
    !integration.managed &&
    !integration.ready &&
    !integration.requestableSource
      ? integration.description
      : undefined
  const connectionPending = connect.isPending || reconnect.isPending
  const canConnect = Boolean(target) && integration.ready && !connectionPending

  const handleConnect = () => {
    if (!target) return
    if ('savedProviderId' in target) {
      if (savedProvider) setSavedConnection({ providerId: savedProvider })
      return
    }
    const message = integration.accounts.some(acceptsRepeatLogin)
      ? `${integration.name} access updated. If you don't see the account you expected, sign in to it with the provider first, then try again.`
      : `${integration.name} connected`
    connect.mutate(
      { organizationId, ...target },
      { onError, onSuccess: () => toast.success(message) }
    )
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
    <CredentialDetailLayout back={back}>
      {children}
      <CredentialDetailHeading
        title={integration.name}
        subtitle={
          unavailableReason || integration.requestableSource ? undefined : integration.description
        }
        leading={<IntegrationTile blockType={integration.provider} icon={integration.icon} />}
      />
      {integration.requestableSource && (
        <SearchSourceAccess
          organizationId={organizationId}
          source={integration.requestableSource}
          connected={!empty}
        />
      )}
      {integration.managed ? (
        <SettingsEmptyState variant='inline'>Organization managed</SettingsEmptyState>
      ) : (
        <SettingsSection
          label={accountId ? 'Account' : 'Accounts'}
          action={
            target && !empty && !accountId && !integration.requestableSource ? (
              <Chip disabled={!canConnect} onClick={handleConnect}>
                Add account
              </Chip>
            ) : undefined
          }
        >
          {accountId && !selected ? (
            <SettingsEmptyState variant='inline'>
              This account is no longer connected.
            </SettingsEmptyState>
          ) : empty ? (
            <SettingsEmptyState variant='inline'>
              <div className='flex flex-col items-center gap-2'>
                <span>{unavailableReason ?? 'No account connected'}</span>
                <Chip variant='primary' disabled={!canConnect} onClick={handleConnect}>
                  {`Connect ${integration.name}`}
                </Chip>
              </div>
            </SettingsEmptyState>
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
                      <li key={site.url} className='text-sm break-all text-[var(--text-body)]'>
                        {site.name}{' '}
                        <span className='text-[var(--text-muted)]'>{siteHost(site.url)}</span>
                      </li>
                    ))}
                  </ul>
                </SettingsField>
              )}
            </div>
          ) : (
            <div className={RESOURCE_LIST_STACK}>
              {integration.accounts.map((account) => (
                <SettingsResourceRow
                  key={account.credentialId}
                  title={account.displayName}
                  description={accountSummary(account)}
                  trailing={accountActions(account)}
                  href={accountHref(account.credentialId)}
                  clickLabel={`Open ${account.displayName} account`}
                  navigable
                />
              ))}
            </div>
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
      {savedConnection && (
        <SavedSearchCredentialModal
          organizationId={organizationId}
          connection={savedConnection}
          onClose={() => setSavedConnection(null)}
          onCreated={() => setSavedConnection(null)}
        />
      )}
    </CredentialDetailLayout>
  )
}
