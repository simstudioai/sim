'use client'

import type { ReactNode } from 'react'
import { ActivityRow, ChipLink } from '@sim/emcn'
import { ArrowLeft, Integration } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import { memberIntegrationEntries } from '@/lib/credential-groups/member-integrations'
import { organizationRoutes } from '@/lib/navigation/paths'
import { IntegrationDetail } from '@/app/o/[organizationId]/integrations/integration-detail'
import {
  integrationViewParsers,
  serializeIntegrationView,
} from '@/app/o/[organizationId]/integrations/search-params'
import { memberIntegrationStatus } from '@/app/o/[organizationId]/integrations/utils'
import {
  GenericSecretSourceIcon,
  GenericSecretSourceRow,
} from '@/app/o/[organizationId]/settings/components/integrations/generic-secret-source'
import { CredentialDetailLayout } from '@/app/workspace/[workspaceId]/components/credential-detail'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { BrandIcon } from '@/blocks/brand-icon'
import { useSearchIntegrations } from '@/ee/sim-search/hooks/search-integrations'
import { useOrganizationAccounts } from '@/hooks/queries/organization-accounts'
import { useOrganizationSecretSource } from '@/hooks/queries/organization-secrets'

interface LiveMemberIntegrationsProps {
  organizationId: string
  search: string
  navigationSearch: string
  onSearchChange: (value: string) => void
  intro?: ReactNode
  action?: ReactNode
}

/** A member's connected accounts, one row per integration, and each integration's detail. */
export function LiveMemberIntegrations({
  organizationId,
  search,
  navigationSearch,
  onSearchChange,
  intro,
  action,
}: LiveMemberIntegrationsProps) {
  const [{ integration, account }] = useQueryStates(integrationViewParsers)
  const inventory = useOrganizationAccounts(organizationId)
  const policies = useSearchIntegrations(organizationId)
  const secrets = useOrganizationSecretSource(organizationId)
  const routes = organizationRoutes(organizationId)
  const href = (selected: string | null, selectedAccount: string | null = null) =>
    serializeIntegrationView(routes.integrations, {
      q: navigationSearch,
      integration: selected,
      account: selectedAccount,
    })
  const entries = inventory.data
    ? memberIntegrationEntries(inventory.data, policies.isSuccess ? policies.data : undefined)
    : []
  const selected = entries.find((entry) => entry.id === integration)
  const status = inventory.error ? (
    <SettingsQueryErrorState
      error={inventory.error}
      fallback='Failed to load your connections'
      isRetrying={inventory.isFetching}
      onRetry={() => void inventory.refetch()}
      variant='inline'
    />
  ) : !inventory.data ? (
    <SettingsEmptyState variant='inline'>Loading your connections...</SettingsEmptyState>
  ) : null
  const errors = (
    <>
      {policies.error && (
        <SettingsQueryErrorState
          error={policies.error}
          fallback='Failed to load Search connections'
          isRetrying={policies.isFetching}
          onRetry={() => void policies.refetch()}
          variant='inline'
        />
      )}
      {secrets.error && (
        <SettingsQueryErrorState
          error={secrets.error}
          fallback='Failed to load secret connections'
          isRetrying={secrets.isFetching}
          onRetry={() => void secrets.refetch()}
          variant='inline'
        />
      )}
    </>
  )
  if (integration) {
    const back = (
      <ChipLink href={href(account ? integration : null)} leftIcon={ArrowLeft}>
        {account ? (selected?.name ?? 'Connection') : 'Connections'}
      </ChipLink>
    )
    if (selected && !status) {
      return (
        <IntegrationDetail
          key={selected.id}
          organizationId={organizationId}
          integration={selected}
          accountId={account}
          accountHref={(credentialId) => href(selected.id, credentialId)}
          back={back}
        >
          {errors}
        </IntegrationDetail>
      )
    }
    return (
      <CredentialDetailLayout back={back}>
        {status ?? (
          <>
            {errors}
            {integration === 'secrets' ? (
              secrets.data?.source ? (
                <ul className='m-0 list-none p-0'>
                  <GenericSecretSourceRow
                    organizationId={organizationId}
                    source={secrets.data.source}
                  />
                </ul>
              ) : (
                <SettingsEmptyState variant='inline'>
                  {secrets.isPending
                    ? 'Loading connection...'
                    : 'This integration is no longer available.'}
                </SettingsEmptyState>
              )
            ) : (
              <SettingsEmptyState variant='inline'>
                {policies.isPending
                  ? 'Loading connection...'
                  : 'This integration is no longer available.'}
              </SettingsEmptyState>
            )}
          </>
        )}
      </CredentialDetailLayout>
    )
  }
  const query = search.trim().toLowerCase()
  const visible = entries.filter((entry) =>
    [entry.provider, entry.name, ...entry.accounts.map((item) => item.displayName)]
      .join(' ')
      .toLowerCase()
      .includes(query)
  )
  const secretSource = secrets.data?.source
  const showSecrets = secretSource && 'generic secrets'.includes(query)
  return (
    <Resource>
      <Resource.Header icon={Integration} title='Connections' aside={action} />
      <Resource.Options
        search={{
          value: navigationSearch,
          onChange: onSearchChange,
          onClearAll: () => onSearchChange(''),
          placeholder: 'Search connections',
        }}
      />
      <div className='min-h-0 flex-1 overflow-y-auto px-4 pb-[env(safe-area-inset-bottom)] md:[scrollbar-gutter:stable_both-edges] md:px-page-inline'>
        <div className='mx-auto flex w-full max-w-page flex-col gap-8 pb-page-block'>
          {intro}
          {errors}
          <SettingsList
            title='Your accounts'
            status={status}
            empty={
              policies.isSuccess && secrets.isSuccess
                ? query
                  ? 'No connections found'
                  : 'No connections available'
                : undefined
            }
          >
            {showSecrets && (
              <ActivityRow
                density='comfortable'
                leading={<GenericSecretSourceIcon />}
                title='Generic Secrets'
                detail={
                  secretSource.mode === 'organization' ? 'Organization managed' : 'Personal secrets'
                }
                href={
                  secretSource.mode === 'member'
                    ? serializeIntegrationView(routes.memberSecrets, { q: navigationSearch })
                    : href('secrets')
                }
              />
            )}
            {visible.map((entry) => (
              <ActivityRow
                key={entry.id}
                density='comfortable'
                leading={<BrandIcon icon={entry.icon} />}
                title={entry.name}
                detail={memberIntegrationStatus(entry)}
                href={href(entry.id)}
              />
            ))}
          </SettingsList>
        </div>
      </div>
    </Resource>
  )
}
