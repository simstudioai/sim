'use client'

import type { ReactNode } from 'react'
import { activityListClass, ActivityRow, ChipLink, EmptyLine } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import { QueryLoadError, ResourceNoResults } from '@/components/resource-states'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import {
  type MemberIntegration,
  memberIntegrationEntries,
} from '@/lib/credential-groups/member-integrations'
import { organizationRoutes } from '@/lib/navigation/paths'
import { IntegrationDetail } from '@/app/o/[organizationId]/integrations/integration-detail'
import {
  integrationViewParsers,
  serializeIntegrationView,
} from '@/app/o/[organizationId]/integrations/search-params'
import {
  GENERIC_SECRETS_META,
  genericSecretSourceDetail,
  GenericSecretSourceRow,
} from '@/app/o/[organizationId]/settings/components/integrations/generic-secret-source'
import { CredentialDetailLayout } from '@/app/workspace/[workspaceId]/components/credential-detail'
import { READING_FRAME_CLASS } from '@/app/workspace/[workspaceId]/components/resource/reading-column'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { IntegrationCategoryFilter } from '@/app/workspace/[workspaceId]/integrations/components/integration-category-filter'
import { IntegrationSection } from '@/app/workspace/[workspaceId]/integrations/components/integration-section'
import { ALL_CATEGORY } from '@/app/workspace/[workspaceId]/integrations/search-params'
import { BrandIcon } from '@/blocks/brand-icon'
import { useOrganizationAccounts } from '@/hooks/queries/organization-accounts'
import { useOrganizationSecretSource } from '@/hooks/queries/organization-secrets'
import { useSearchIntegrations } from '@/hooks/queries/search-integrations'

interface LiveMemberIntegrationsProps {
  organizationId: string
  search: string
  navigationSearch: string
  onSearchChange: (value: string) => void
  /** The category filter: an `IntegrationType`, or `ALL_CATEGORY`. */
  category: string
  onCategoryChange: (category: string) => void
  /** Clears the search and the category together. */
  onClearFilters: () => void
  intro?: ReactNode
  /** A page action that is not a plain chip (Slack onboarding's), at the end of the control bar. */
  action?: ReactNode
}

/** Whether the member can use an app now: an account of theirs, or the organization's own access. */
function isConnected(entry: MemberIntegration) {
  return entry.accounts.length > 0 || entry.managed === true
}

/** A connected app's second line: who holds the access, or how many accounts the member has. */
function connectedDetail(entry: MemberIntegration) {
  if (entry.managed) return 'Organization managed'
  return entry.accounts.length === 1 ? '1 account' : `${entry.accounts.length} accounts`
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
  search,
  navigationSearch,
  onSearchChange,
  category,
  onCategoryChange,
  onClearFilters,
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
    <QueryLoadError query={inventory} fallback="Couldn't load your connections" />
  )
  const status = isBlockingQueryError(inventory) ? inventoryError : null
  const errors = (
    <>
      {!status && inventoryError}
      {policies.error && (
        <QueryLoadError query={policies} fallback="Couldn't load Search connections" />
      )}
      {secrets.error && (
        <QueryLoadError query={secrets} fallback="Couldn't load secret connections" />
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
  const categoryOptions = [
    ALL_CATEGORY,
    ...[
      ...new Set(entries.flatMap((entry) => (entry.category === null ? [] : [entry.category]))),
    ].sort((a, b) => a.localeCompare(b)),
  ]
  /** A category no app here files under, or a stale link to one, falls back to All. */
  const selectedCategory = categoryOptions.includes(category) ? category : ALL_CATEGORY
  const isAllCategories = selectedCategory === ALL_CATEGORY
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
   * is Connected; member mode asks them to save their own values, so it is Available: whether
   * they have saved any would mean loading the values themselves.
   */
  const secretsRow = secretSource &&
    isAllCategories &&
    GENERIC_SECRETS_META.name.toLowerCase().includes(query) && (
      <ActivityRow
        leading={<BrandIcon icon={GENERIC_SECRETS_META.icon} />}
        title={GENERIC_SECRETS_META.name}
        detail={genericSecretSourceDetail(secretSource.mode, false)}
        href={
          secretSource.mode === 'member'
            ? serializeIntegrationView(routes.memberSecrets, {
                q: navigationSearch,
                category,
              })
            : href('secrets')
        }
      />
    )
  const secretsConnected = secretSource?.mode === 'organization'
  const loaded = !status && accounts && !policies.isPending && !secrets.isPending
  const filtered = Boolean(query) || !isAllCategories
  const isEmpty = !connected.length && !available.length && !secretsRow
  const row = (entry: MemberIntegration, detail: string | undefined, metadata?: string) => (
    <ActivityRow
      key={entry.id}
      leading={<BrandIcon icon={entry.icon} />}
      title={entry.name}
      detail={detail}
      textMetadata={metadata}
      href={href(entry.id)}
    />
  )
  return (
    <Resource>
      <div className={READING_FRAME_CLASS}>
        <Resource.Header reading title='Connect' />
        <Resource.Options
          search={{
            value: navigationSearch,
            onChange: onSearchChange,
            onClearAll: onClearFilters,
            placeholder: 'Search connections…',
          }}
          asideEnd={
            <IntegrationCategoryFilter
              categories={categoryOptions}
              value={selectedCategory}
              onChange={onCategoryChange}
            />
          }
          trailing={action}
        />
      </div>
      <Resource.Body width='reading' className='gap-8'>
        {intro}
        {errors}
        {status}
        {loaded && (
          <>
            {(connected.length > 0 || (secretsRow && secretsConnected)) && (
              <IntegrationSection label='Connected'>
                {secretsConnected && secretsRow}
                {connected.map((entry) =>
                  row(
                    entry,
                    connectedDetail(entry),
                    !entry.managed && !entry.ready && entry.availability
                      ? entry.availability
                      : needsReconnect(entry)
                        ? 'Reconnect needed'
                        : undefined
                  )
                )}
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
                    noun='connections'
                    search={navigationSearch}
                    filterCount={isAllCategories ? 0 : 1}
                    onClear={onClearFilters}
                  />
                ) : (
                  'No connections available'
                )}
              </EmptyLine>
            )}
          </>
        )}
      </Resource.Body>
    </Resource>
  )
}
