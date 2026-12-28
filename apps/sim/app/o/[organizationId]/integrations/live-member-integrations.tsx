'use client'

import type { ReactNode } from 'react'
import { ActivityRow, EmptyLine } from '@sim/emcn'
import { useQueryStates } from 'nuqs'
import { DetailsPage } from '@/components/details-header/details-header'
import { EmptyState } from '@/components/empty-state/empty-state'
import { QueryLoadError, ResourceNoResults } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import { countLabel } from '@/lib/core/utils/count-label'
import {
  type MemberIntegration,
  memberIntegrationEntries,
} from '@/lib/credential-groups/member-integrations'
import { organizationRoutes } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { IntegrationDetail } from '@/app/o/[organizationId]/integrations/integration-detail'
import {
  connectionsSearchParsers,
  connectionsSearchUrlKeys,
  integrationViewParsers,
  serializeIntegrationView,
} from '@/app/o/[organizationId]/integrations/search-params'
import {
  GENERIC_SECRETS_META,
  genericSecretSourceDetail,
} from '@/app/o/[organizationId]/settings/components/integrations/generic-secret-source'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  integrationCategoryFilter,
  integrationCategoryOptions,
} from '@/app/workspace/[workspaceId]/integrations/components/integration-category-filter'
import { IntegrationSection } from '@/app/workspace/[workspaceId]/integrations/components/integration-section'
import { ALL_CATEGORY } from '@/app/workspace/[workspaceId]/integrations/search-params'
import { BrandIcon } from '@/blocks/brand-icon'
import { useOrganizationAccounts } from '@/hooks/queries/organization-accounts'
import { useOrganizationSecretSource } from '@/hooks/queries/organization-secrets'
import { useSearchIntegrations } from '@/hooks/queries/search-integrations'
import { useDebounce } from '@/hooks/use-debounce'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

interface LiveMemberIntegrationsProps {
  organizationId: string
  intro?: ReactNode
  /** A page action that is not a plain chip (Slack onboarding's), at the end of the control bar. */
  action?: ReactNode
}

/** Whether the member can use an app now: an account of theirs, or the organization's own access. */
function isConnected(entry: MemberIntegration) {
  return entry.accounts.length > 0 || entry.managed === true
}

/** Who holds the access, then what still needs doing ("1 account · Reconnect needed"), like Available rows. */
function connectedDetail(entry: MemberIntegration) {
  const holder = entry.managed
    ? 'Organization managed'
    : countLabel(entry.accounts.length, 'account')
  const status =
    !entry.ready && entry.availability
      ? entry.availability
      : needsReconnect(entry)
        ? 'Reconnect needed'
        : undefined
  return status ? `${holder} · ${status}` : holder
}

function needsReconnect(entry: MemberIntegration) {
  return entry.accounts.some(
    (account) =>
      account.status === 'needs_reauth' && entry.reconnectAccountIds.includes(account.credentialId)
  )
}

/**
 * A member's apps under Connected and Available, filtered by search and category, and each app's
 * detail.
 */
export function LiveMemberIntegrations({
  organizationId,
  intro,
  action,
}: LiveMemberIntegrationsProps) {
  const [{ integration, account }] = useQueryStates(integrationViewParsers)
  /** `category` is an `IntegrationType`, or `ALL_CATEGORY`. */
  const [{ search, category }, setFilters] = useQueryStates(
    connectionsSearchParsers,
    connectionsSearchUrlKeys
  )
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setFilters({ search: value }, options)
  )
  const filterSearch = useDebounce(search.trim(), SEARCH_DEBOUNCE_MS)
  const clearFilters = () => void setFilters({ search: '', category: null })
  const inventory = useOrganizationAccounts(organizationId)
  const policies = useSearchIntegrations(organizationId)
  const secrets = useOrganizationSecretSource(organizationId)
  const routes = organizationRoutes(organizationId)
  const href = (selected: string | null, selectedAccount: string | null = null) =>
    serializeIntegrationView(routes.integrations, {
      search,
      category,
      integration: selected,
      account: selectedAccount,
    })
  const accounts = readableData(inventory)
  const policyList = readableData(policies)
  const secretSource = readableData(secrets)?.source
  const entries = accounts ? memberIntegrationEntries(accounts, policyList) : []
  const selected = entries.find((entry) => entry.id === integration)
  const inventoryError = inventory.error && (
    <QueryLoadError query={inventory} fallback="Couldn't load your integrations" />
  )
  const status = isBlockingQueryError(inventory) ? inventoryError : null
  const errors = (
    <>
      {!status && inventoryError}
      {policies.error && (
        <QueryLoadError query={policies} fallback="Couldn't load Search integrations" />
      )}
      {secrets.error && <QueryLoadError query={secrets} fallback="Couldn't load Generic secrets" />}
    </>
  )
  if (integration) {
    const backHref = href(account ? integration : null)
    if (selected && !status) {
      return (
        <IntegrationDetail
          key={selected.id}
          organizationId={organizationId}
          integration={selected}
          accountId={account}
          accountHref={(credentialId) => href(selected.id, credentialId)}
          availabilityPending={policies.isPending}
          backHref={backHref}
        >
          {errors}
        </IntegrationDetail>
      )
    }
    return (
      <DetailsPage backHref={backHref}>
        {status ?? (
          <>
            {errors}
            {policies.isError ? null : policies.isPending || inventory.isPending ? (
              <LoadingStatus>Loading integration…</LoadingStatus>
            ) : (
              <EmptyState inset='none' title='Integration not found' />
            )}
          </>
        )}
      </DetailsPage>
    )
  }
  const query = filterSearch.toLowerCase()
  const categoryOptions = integrationCategoryOptions(entries.map((entry) => entry.category))
  /** A category no app here files under, or a stale link to one, falls back to All. */
  const selectedCategory = categoryOptions.includes(category) ? category : ALL_CATEGORY
  const isAllCategories = selectedCategory === ALL_CATEGORY
  const categoryFilter = integrationCategoryFilter({
    categories: categoryOptions,
    value: selectedCategory,
    onChange: (next) => void setFilters({ category: next }),
  })
  const visible = entries.filter(
    (entry) =>
      (isAllCategories || entry.category === selectedCategory) &&
      [
        entry.provider,
        entry.name,
        entry.description,
        ...entry.accounts.map((item) => item.displayName),
      ]
        .join(' ')
        .toLowerCase()
        .includes(query)
  )
  const connected = visible.filter(isConnected)
  const available = visible.filter((entry) => !isConnected(entry))
  /**
   * Generic secrets file under no category. Organization mode works for the member as is, so it
   * is Connected and has nothing to open; member mode asks them to save their own values, so it
   * is Available and opens them: whether they have saved any would mean loading the values.
   */
  const secretsRow =
    secretSource &&
    isAllCategories &&
    GENERIC_SECRETS_META.name.toLowerCase().includes(query) &&
    (secretSource.mode === 'member' ? (
      <ActivityRow
        leading={<BrandIcon icon={GENERIC_SECRETS_META.icon} />}
        title={GENERIC_SECRETS_META.name}
        detail={genericSecretSourceDetail('member', false)}
        href={serializeIntegrationView(routes.memberSecrets, {
          search,
          category,
        })}
      />
    ) : (
      <ActivityRow
        readOnly
        leading={<BrandIcon icon={GENERIC_SECRETS_META.icon} />}
        title={GENERIC_SECRETS_META.name}
        detail={genericSecretSourceDetail('organization', false)}
      />
    ))
  const secretsConnected = secretSource?.mode === 'organization'
  const loaded = !status && accounts && !policies.isPending && !secrets.isPending
  const filtered = Boolean(query) || !isAllCategories
  const isEmpty = !connected.length && !available.length && !secretsRow
  const row = (entry: MemberIntegration, detail: string | undefined) => (
    <ActivityRow
      key={entry.id}
      leading={<BrandIcon icon={entry.icon} />}
      title={entry.name}
      detail={detail}
      href={href(entry.id)}
    />
  )
  return (
    <Resource>
      <Resource.Header title='Connect' />
      <Resource.Options
        search={{
          value: search,
          onChange: setSearch,
          onClearAll: clearFilters,
          placeholder: 'Search integrations…',
        }}
        filter={categoryFilter.filter}
        filterTags={categoryFilter.filterTags}
        trailing={action}
      />
      <Resource.Body className='gap-8'>
        {intro}
        {errors}
        {status}
        {loaded && (
          <>
            {(connected.length > 0 || (secretsRow && secretsConnected)) && (
              <IntegrationSection label='Connected'>
                {secretsConnected && secretsRow}
                {connected.map((entry) => row(entry, connectedDetail(entry)))}
              </IntegrationSection>
            )}
            {(available.length > 0 || (secretsRow && !secretsConnected)) && (
              <IntegrationSection label='Available'>
                {!secretsConnected && secretsRow}
                {available.map((entry) =>
                  row(
                    entry,
                    entry.ready ? entry.description : (entry.availability ?? entry.description)
                  )
                )}
              </IntegrationSection>
            )}
            {isEmpty && policies.isSuccess && secrets.isSuccess && (
              <EmptyLine>
                {filtered ? (
                  <ResourceNoResults
                    noun='integrations'
                    search={search}
                    filterCount={isAllCategories ? 0 : 1}
                    onClear={clearFilters}
                  />
                ) : (
                  'No integrations available'
                )}
              </EmptyLine>
            )}
          </>
        )}
      </Resource.Body>
    </Resource>
  )
}
