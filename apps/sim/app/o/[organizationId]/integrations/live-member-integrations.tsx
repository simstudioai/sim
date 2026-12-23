'use client'

import type { ReactNode } from 'react'
import { activityListClass, ActivityRow, ChipLink, EmptyLine } from '@sim/emcn'
import { ArrowLeft, Integration } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { memberIntegrationEntries } from '@/lib/credential-groups/member-integrations'
import { organizationRoutes } from '@/lib/navigation/paths'
import { IntegrationDetail } from '@/app/o/[organizationId]/integrations/integration-detail'
import {
  integrationViewParsers,
  serializeIntegrationView,
} from '@/app/o/[organizationId]/integrations/search-params'
import { memberIntegrationStatus } from '@/app/o/[organizationId]/integrations/utils'
import {
  GENERIC_SECRETS_META,
  genericSecretSourceDetail,
  GenericSecretSourceRow,
} from '@/app/o/[organizationId]/settings/components/integrations/generic-secret-source'
import { CredentialDetailLayout } from '@/app/workspace/[workspaceId]/components/credential-detail'
import { READING_FRAME_CLASS } from '@/app/workspace/[workspaceId]/components/resource/reading-column'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { BrandIcon } from '@/blocks/brand-icon'
import { useOrganizationAccounts } from '@/hooks/queries/organization-accounts'
import { useOrganizationSecretSource } from '@/hooks/queries/organization-secrets'
import { useSearchIntegrations } from '@/hooks/queries/search-integrations'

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
  const accounts = isBlockingQueryError(inventory) ? undefined : inventory.data
  const policyList = isBlockingQueryError(policies) ? undefined : policies.data
  const secretSource = isBlockingQueryError(secrets) ? undefined : secrets.data?.source
  const entries = accounts ? memberIntegrationEntries(accounts, policyList) : []
  const selected = entries.find((entry) => entry.id === integration)
  const inventoryError = inventory.error && (
    <SettingsQueryErrorState
      error={inventory.error}
      fallback="Couldn't load your connections"
      isRetrying={inventory.isFetching}
      onRetry={() => void inventory.refetch()}
    />
  )
  const status = isBlockingQueryError(inventory) ? inventoryError : null
  const errors = (
    <>
      {!status && inventoryError}
      {policies.error && (
        <SettingsQueryErrorState
          error={policies.error}
          fallback="Couldn't load Search connections"
          isRetrying={policies.isFetching}
          onRetry={() => void policies.refetch()}
        />
      )}
      {secrets.error && (
        <SettingsQueryErrorState
          error={secrets.error}
          fallback="Couldn't load secret connections"
          isRetrying={secrets.isFetching}
          onRetry={() => void secrets.refetch()}
        />
      )}
    </>
  )
  if (integration) {
    const back = (
      <ChipLink href={href(account ? integration : null)} leftIcon={ArrowLeft}>
        Back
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
              secretSource ? (
                <ul className={activityListClass}>
                  <GenericSecretSourceRow organizationId={organizationId} source={secretSource} />
                </ul>
              ) : secrets.isPending || secrets.isError ? null : (
                <EmptyLine>Integration not found</EmptyLine>
              )
            ) : policies.isPending || policies.isError || inventory.isPending ? null : (
              <EmptyLine>Integration not found</EmptyLine>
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
  const showSecrets = secretSource && 'generic secrets'.includes(query)
  return (
    <Resource>
      <div className={READING_FRAME_CLASS}>
        <Resource.Header reading icon={Integration} title='Connect' aside={action} />
        <Resource.Options
          search={{
            value: navigationSearch,
            onChange: onSearchChange,
            onClearAll: () => onSearchChange(''),
            placeholder: 'Search connections…',
          }}
        />
      </div>
      <Resource.Body width='reading' className='gap-8'>
        {intro}
        {errors}
        {status}
        {!status && accounts && !policies.isPending && !secrets.isPending && (
          <SettingsList
            empty={
              policies.isSuccess && secrets.isSuccess
                ? query
                  ? 'No matching connections'
                  : 'No connections available'
                : undefined
            }
          >
            {showSecrets && (
              <ActivityRow
                leading={<BrandIcon icon={GENERIC_SECRETS_META.icon} />}
                title={GENERIC_SECRETS_META.name}
                detail={genericSecretSourceDetail(secretSource.mode, false)}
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
                leading={<BrandIcon icon={entry.icon} />}
                title={entry.name}
                detail={memberIntegrationStatus(entry)}
                href={href(entry.id)}
              />
            ))}
          </SettingsList>
        )}
      </Resource.Body>
    </Resource>
  )
}
