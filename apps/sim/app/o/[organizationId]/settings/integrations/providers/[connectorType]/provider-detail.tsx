'use client'

import { useState } from 'react'
import { ActivityRow, EmptyLine } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { useQueryState, useQueryStates } from 'nuqs'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { getSearchConnectionLabels } from '@/lib/knowledge/connectors/connection-labels'
import { getConnectorAccessAvailability } from '@/lib/knowledge/connectors/search-connectors'
import {
  searchSetupAccessParam,
  searchSetupParam,
} from '@/lib/knowledge/connectors/search-setup-params'
import { organizationRoutes } from '@/lib/navigation/paths'
import { allowlistDenies } from '@/lib/permission-groups/capabilities'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { connectedAccountsParam } from '@/app/o/[organizationId]/settings/components/integrations/search-params'
import { OrganizationSlackAccountRemoval } from '@/app/o/[organizationId]/settings/components/integrations/slack-account-removal'
import { OrganizationSlackAccountSetup } from '@/app/o/[organizationId]/settings/components/integrations/slack-account-setup'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import { SearchSourceSetup } from '@/ee/sim-search/components/integrations/search-source-setup'
import { useSearchSources } from '@/hooks/queries/kb/connectors'
import { useOrganizationAccounts } from '@/hooks/queries/organization-accounts'
import { useSearchIntegrations } from '@/hooks/queries/search-integrations'
import { useDebounce } from '@/hooks/use-debounce'
import { usePermissionConfig } from '@/hooks/use-permission-config'

interface OrganizationProviderDetailProps {
  connectorType: string
}

export function OrganizationProviderDetail({ connectorType }: OrganizationProviderDetailProps) {
  const { organization, viewer, searchAccess } = useOrganizationContext()
  const router = useRouter()
  const meta = CONNECTOR_META_REGISTRY[connectorType]
  const [search, setSearch] = useSettingsSearch()
  const sourceSearch = useDebounce(search.trim(), SEARCH_DEBOUNCE_MS)
  const [removingSlackAccounts, setRemovingSlackAccounts] = useState(false)
  const scope = { kind: 'organization', organizationId: organization.id } as const
  const overview = useSearchIntegrations(organization.id)
  const sources = useSearchSources(scope, {
    connectorType,
    search: sourceSearch,
    enabled: viewer.isAdmin,
  })
  const availability = usePermissionConfig()
  const accounts = useOrganizationAccounts(
    viewer.isAdmin && connectorType === 'slack' ? organization.id : undefined
  )
  const [, setSetup] = useQueryStates(
    {
      [searchSetupParam.key]: searchSetupParam.parser,
      [searchSetupAccessParam.key]: searchSetupAccessParam.parser,
    },
    { history: 'replace' }
  )
  const [, setConnectedAccounts] = useQueryState(
    connectedAccountsParam.key,
    connectedAccountsParam.parser
  )
  const overviewBlocked = isBlockingQueryError(overview)
  const sourcesBlocked = isBlockingQueryError(sources)
  const sourcesData = sourcesBlocked ? undefined : sources.data
  const accountsData = isBlockingQueryError(accounts) ? undefined : accounts.data
  const provider = (overviewBlocked ? undefined : overview.data)?.find(
    (item) => item.connectorType === connectorType
  )
  const approved = provider?.approved === true
  const back = {
    onSelect: () =>
      leaveToSettingsPage(
        router,
        organizationRoutes(organization.id).settingsSection('integrations')
      ),
  }
  if (!viewer.isAdmin || !meta) return null
  const labels = getSearchConnectionLabels(connectorType)
  const searchField = {
    value: search,
    onChange: setSearch,
    placeholder: labels.searchPlaceholder,
  }
  const access = getConnectorAccessAvailability(meta, availability.integrationAvailability, {
    memberAccessAvailable: searchAccess.memberScoped,
    mirroredAccessAvailable: searchAccess.sourceMirrored,
    oauthServiceAvailability: availability.oauthServiceAvailability,
    isIntegrationAvailabilityReady: availability.isIntegrationAvailabilityReady,
  })
  const unavailable =
    availability.isIntegrationAvailabilityReady && !access.admin && !access.members
  const panel = {
    back,
    title: meta.name,
    meta: approved && unavailable ? 'Unavailable in this deployment' : undefined,
    docsLink: meta.searchDocsUrl,
    search: searchField,
  }
  const option = accountsData?.credentialGroup?.options.find(
    (item) => item.provider === 'slack' && item.status === 'active'
  )
  const group = accountsData?.credentialGroup
  const removalActions: SettingsAction[] =
    connectorType === 'slack' && group?.options.some((item) => item.provider === 'slack')
      ? [
          deleteAction(() => setRemovingSlackAccounts(true), {
            label: 'Remove app setup',
            disabled: accounts.isFetching,
          }),
        ]
      : []
  const needsSlackSetup =
    connectorType === 'slack' &&
    (option?.provider !== 'slack' || option.configurationStatus !== 'ready')
  const pending =
    overview.isPending || overviewBlocked || !availability.isIntegrationAvailabilityReady
  const connectorAllowed = !allowlistDenies(viewer.allowedKnowledgeConnectors, connectorType)
  const startSource = () =>
    void setSetup({
      addConnector: searchSetupParam.parser.parse(connectorType),
      'source-access': access.admin ? null : 'members',
    })
  const actions: SettingsAction[] = approved
    ? [
        ...(needsSlackSetup ||
        (connectorAllowed && (access.admin || (connectorType === 'github' && access.members)))
          ? [
              {
                label: needsSlackSetup
                  ? 'Set up Slack app'
                  : getSearchConnectionLabels(connectorType, access.admin ? 'admin' : 'members')
                      .add,
                icon: Plus,
                variant: 'primary' as const,
                disabled: pending || (connectorType === 'slack' && !accountsData),
                onSelect: needsSlackSetup ? () => void setConnectedAccounts('slack') : startSource,
              },
            ]
          : []),
      ]
    : []
  actions.push(...removalActions)
  if (overviewBlocked)
    return (
      <SettingsPanel {...panel}>
        <SettingsQueryErrorState
          error={overview.error}
          fallback="Couldn't load integration"
          isRetrying={overview.isFetching}
          onRetry={() => void overview.refetch()}
        />
      </SettingsPanel>
    )
  if (overview.isPending) return <SettingsPanel {...panel} />

  const connections =
    sourcesData?.filter(
      (source) =>
        source.accessMode === 'admin' || (connectorType === 'github' && source.isGitHubInstallation)
    ) ?? []
  const renderSources = () => (
    <SettingsPanel {...panel} actions={actions}>
      {overview.error && (
        <SettingsQueryErrorState
          error={overview.error}
          fallback="Couldn't load integration"
          isRetrying={overview.isFetching}
          onRetry={() => void overview.refetch()}
        />
      )}
      {availability.integrationAvailabilityError && (
        <SettingsQueryErrorState
          error={availability.integrationAvailabilityError}
          fallback="Couldn't load connection availability"
          isRetrying={availability.isIntegrationAvailabilityFetching}
          onRetry={() => void availability.refetchIntegrationAvailability()}
        />
      )}
      {connectorType === 'slack' && accounts.isError && (
        <SettingsQueryErrorState
          error={accounts.error}
          fallback="Couldn't load account connections"
          isRetrying={accounts.isFetching}
          onRetry={() => void accounts.refetch()}
        />
      )}
      {sources.error && (sourcesBlocked || !sources.isFetchNextPageError) && (
        <SettingsQueryErrorState
          error={sources.error}
          fallback="Couldn't load connections"
          isRetrying={sources.isFetching}
          onRetry={() => void sources.refetch()}
        />
      )}
      {!sources.isPending &&
        !sourcesBlocked &&
        (sourceSearch && connections.length === 0 && !sources.hasNextPage && !sources.isError ? (
          <EmptyLine>No matching connections</EmptyLine>
        ) : (
          <SettingsList
            title='Connections'
            empty={
              sources.hasNextPage
                ? undefined
                : unavailable
                  ? 'Unavailable in this deployment'
                  : !approved
                    ? 'Integration not activated'
                    : labels.empty
            }
          >
            {connections.map((source) => (
              <ActivityRow
                key={source.connectorId}
                title={source.sourceDescription || meta.name}
                detail={!approved ? 'Unavailable' : !source.enabled ? 'Paused' : undefined}
                href={organizationRoutes(organization.id).searchSource(source.connectorId)}
              />
            ))}
          </SettingsList>
        ))}
      {!sources.isPending && !sourcesBlocked && (
        <SettingsListPagination {...sources} fallback="Couldn't load more connections" />
      )}
    </SettingsPanel>
  )
  return (
    <>
      {renderSources()}
      <SearchSourceSetup
        scope={scope}
        canAdmin={viewer.isAdmin}
        allowedConnectors={viewer.allowedKnowledgeConnectors}
        canConnectAccount={viewer.canConnectPersonalCredentials}
        memberAccessAvailable={searchAccess.memberScoped}
        mirroredAccessAvailable={searchAccess.sourceMirrored}
      />
      <OrganizationSlackAccountSetup />
      {removingSlackAccounts && group && (
        <OrganizationSlackAccountRemoval
          organizationId={organization.id}
          group={group}
          onClose={() => setRemovingSlackAccounts(false)}
          onRemoved={() => setRemovingSlackAccounts(false)}
        />
      )}
    </>
  )
}
