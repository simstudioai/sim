'use client'

import { useState } from 'react'
import { ActivityRow, ChipConfirmModal, EmptyLine, toast } from '@sim/emcn'
import { Plus, Settings, ShieldCheck, Users } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { SearchIntegrationApproval } from '@/lib/api/contracts/knowledge/search-integrations'
import { assistantAccountOptions } from '@/lib/credential-groups/member-integrations'
import { hasSlackSearchUserScopes } from '@/lib/credential-groups/slack-managed-user-scopes'
import {
  defaultLiveSearchPolicy,
  LIVE_SEARCH_SCOPE_FIELDS,
  LIVE_SEARCH_SERVICE_PROVIDERS,
} from '@/lib/knowledge/live/policy-schema'
import {
  getLiveSearchAccessAvailability,
  LIVE_SEARCH_SOURCE_TYPES,
  liveSearchMcpConnector,
  liveSearchMemberAccountProvider,
} from '@/lib/knowledge/live/source-catalog'
import { organizationRoutes } from '@/lib/navigation/paths'
import { AssistantAccountIntegrations } from '@/app/o/[organizationId]/integrations/assistant-account-integrations'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { AddOrganizationSourceModal } from '@/app/o/[organizationId]/settings/components/integrations/add-organization-source-modal'
import {
  GENERIC_SECRETS_META,
  GENERIC_SECRETS_SOURCE_TYPE,
  GenericSecretSourceModal,
  GenericSecretSourceRow,
} from '@/app/o/[organizationId]/settings/components/integrations/generic-secret-source'
import { connectedAccountsParam } from '@/app/o/[organizationId]/settings/components/integrations/search-params'
import { OrganizationSlackAccountSetup } from '@/app/o/[organizationId]/settings/components/integrations/slack-account-setup'
import { deleteAction, openLinkAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  type RowAction,
  SettingsRowActions,
} from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { BrandIcon } from '@/blocks/brand-icon'
import { LiveSearchPolicyModal } from '@/ee/sim-search/components/integrations/live-search-policy-modal'
import { useUpdateSearchIntegration } from '@/ee/sim-search/hooks/search-integrations'
import { useOrganizationAccounts } from '@/hooks/queries/organization-accounts'
import { useOrganizationSecretSource } from '@/hooks/queries/organization-secrets'
import { useSearchIntegrations } from '@/hooks/queries/search-integrations'
import { usePermissionConfig } from '@/hooks/use-permission-config'

/** A failed source change, in the settings toast form. */
function toastUpdateError(title: string) {
  return (error: unknown) =>
    toast.error(title, { description: getUserFacingErrorMessage(error, '') })
}

export function LiveSearchSettings() {
  const { organization, viewer, searchAccess } = useOrganizationContext()
  const policies = useSearchIntegrations(organization.id)
  const secrets = useOrganizationSecretSource(organization.id)
  const accounts = useOrganizationAccounts(viewer.isAdmin ? organization.id : undefined)
  const accountsData = isBlockingQueryError(accounts) ? undefined : accounts.data
  const policiesData = isBlockingQueryError(policies) ? undefined : policies.data
  const secretsData = isBlockingQueryError(secrets) ? undefined : secrets.data
  const update = useUpdateSearchIntegration()
  const availability = usePermissionConfig()
  const router = useRouter()
  const [search, setSearch] = useSettingsSearch()
  const [editing, setEditing] = useState<SearchIntegrationApproval | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [addingSecrets, setAddingSecrets] = useState(false)
  const [, setConnectedAccounts] = useQueryState(
    connectedAccountsParam.key,
    connectedAccountsParam.parser
  )
  if (!viewer.isAdmin) return null

  const added =
    policiesData?.filter((row) => row.approved && LIVE_SEARCH_SCOPE_FIELDS[row.connectorType]) ?? []
  const visible = added.flatMap((integration) => {
    const entry = LIVE_SEARCH_SOURCE_TYPES.find(([type]) => type === integration.connectorType)
    return entry && entry[1].name.toLowerCase().includes(search.toLowerCase())
      ? [{ integration, type: entry[0], meta: entry[1] }]
      : []
  })
  const secretSource = secretsData?.source
  const sourcesLoaded = Boolean(policiesData && secretsData)
  /** Any failed read raises the notice; a failed refetch that was not refused keeps the rows. */
  const sourcesError = policies.error ?? secrets.error
  /** Member-account apps listed above count as sources, so the list does not claim there are none. */
  const memberAppsListed = accountsData
    ? assistantAccountOptions(accountsData, search).visible.length > 0
    : false
  const showSecrets =
    secretSource && GENERIC_SECRETS_META.name.toLowerCase().includes(search.toLowerCase())
  const availableToAdd = [
    ...LIVE_SEARCH_SOURCE_TYPES.filter(
      ([type]) =>
        (type !== 'zoom' ||
          policiesData?.some((row) => row.connectorType === type && row.available !== false)) &&
        LIVE_SEARCH_SCOPE_FIELDS[type] &&
        !added.some((row) => row.connectorType === type)
    ).map(([type, meta]) => ({
      type,
      meta,
      availabilityStatus:
        (type !== 'hubspot' && type !== 'zoom') || accounts.isSuccess
          ? undefined
          : accounts.isError
            ? ('error' as const)
            : ('loading' as const),
      access: getLiveSearchAccessAvailability(type, availability.integrationAvailability, {
        memberAccessAvailable: searchAccess.memberScoped,
        availableMcpConnectors: accountsData?.availableMcpConnectors,
        mirroredAccessAvailable: searchAccess.sourceMirrored,
        oauthServiceAvailability: availability.oauthServiceAvailability,
        isIntegrationAvailabilityReady: availability.isIntegrationAvailabilityReady,
      }),
    })),
    ...(!secretSource
      ? [
          {
            type: GENERIC_SECRETS_SOURCE_TYPE,
            meta: GENERIC_SECRETS_META,
            access: { admin: true, members: true },
          },
        ]
      : []),
  ]
  const routes = organizationRoutes(organization.id)
  const sourceRows = visible.map(({ integration, type, meta }) => {
    const serviceAccount = type === 'gitlab' || integration.policy?.accessMode === 'service_account'
    const memberProvider = liveSearchMemberAccountProvider(type)
    const mcpProvider = liveSearchMcpConnector(type)
    const group = accountsData?.credentialGroup
    const slackOption = group?.options.find((option) => option.provider === 'slack')
    const needsSlackSetup =
      type === 'slack' &&
      accountsData &&
      (group?.status !== 'active' ||
        slackOption?.status !== 'active' ||
        slackOption.configurationStatus !== 'ready' ||
        !hasSlackSearchUserScopes(slackOption.requiredScopes))
    const needsMemberSetup =
      integration.available !== false &&
      accountsData &&
      (memberProvider || mcpProvider) &&
      (group?.status !== 'active' ||
        (mcpProvider
          ? !group.mcpServers.some(
              (server) => server.managedConnectorId === mcpProvider && server.enabled
            )
          : !group.options.some(
              (option) =>
                option.provider === memberProvider &&
                option.status === 'active' &&
                option.configurationStatus === 'ready'
            )))
    const scope = serviceAccount
      ? type === 'gitlab'
        ? 'Connections and permissions'
        : type === 'github'
          ? 'GitHub App repositories'
          : integration.policy?.sourceId
            ? 'Service account'
            : 'Service account · Add a connection'
      : 'Member accounts'
    /** The row opens its policy where it has one; a pending next step is its primary. */
    const actions: RowAction[] = [
      deleteAction(() => setRemoving(type), { label: 'Remove', disabled: update.isPending }),
      ...(needsMemberSetup
        ? [
            {
              label: 'Set up accounts',
              icon: Users,
              primary: true,
              disabled: update.isPending,
              onSelect: () =>
                update.mutate(
                  {
                    organizationId: organization.id,
                    connectorType: type,
                    approved: true,
                    policy: integration.policy ?? defaultLiveSearchPolicy(type),
                  },
                  {
                    onSuccess: () => toast.success('Source settings saved'),
                    onError: toastUpdateError("Couldn't set up accounts"),
                  }
                ),
            },
          ]
        : []),
      ...(type === 'slack'
        ? [
            {
              label: needsSlackSetup ? 'Verify permissions' : 'Slack app',
              icon: needsSlackSetup ? ShieldCheck : Settings,
              primary: needsSlackSetup && !needsMemberSetup,
              onSelect: () => void setConnectedAccounts('slack'),
            },
          ]
        : []),
      ...(serviceAccount
        ? [
            openLinkAction(
              routes.searchProvider(type),
              type === 'github' ? 'Repositories' : 'Connections'
            ),
          ]
        : []),
    ]
    return {
      type,
      name: meta.name,
      icon: meta.icon,
      detail:
        integration.available === false
          ? 'Unavailable'
          : needsSlackSetup
            ? 'Member accounts · Verify Search permissions'
            : scope,
      actions,
      configure:
        LIVE_SEARCH_SERVICE_PROVIDERS.includes(type) && type !== 'gitlab'
          ? () => setEditing(integration)
          : undefined,
    }
  })
  return (
    <SettingsPanel
      actions={
        sourcesLoaded
          ? [
              {
                label: 'Add source',
                icon: Plus,
                variant: 'primary',
                disabled: !availableToAdd.length || update.isPending,
                disabledReason: availableToAdd.length ? undefined : 'Every source is already added',
                onSelect: () => setAdding(true),
              },
            ]
          : []
      }
      search={{ value: search, onChange: setSearch, placeholder: 'Search sources…' }}
    >
      {accountsData && (
        <AssistantAccountIntegrations
          organizationId={organization.id}
          search={search}
          data={accountsData}
          policies={policiesData}
          admin
        />
      )}
      {sourcesLoaded && search && !showSecrets && sourceRows.length === 0 ? (
        memberAppsListed ? null : (
          <EmptyLine>No matching sources</EmptyLine>
        )
      ) : (
        (sourcesLoaded || sourcesError) && (
          <SettingsList
            title='Sources'
            empty={
              !sourcesLoaded
                ? undefined
                : memberAppsListed
                  ? 'No other sources yet'
                  : 'No sources yet'
            }
            status={
              sourcesError ? (
                <SettingsQueryErrorState
                  error={sourcesError}
                  fallback="Couldn't load sources"
                  isRetrying={policies.isFetching || secrets.isFetching}
                  onRetry={() => {
                    void policies.refetch()
                    void secrets.refetch()
                  }}
                />
              ) : undefined
            }
          >
            {sourcesLoaded && showSecrets && (
              <GenericSecretSourceRow
                organizationId={organization.id}
                source={secretSource}
                admin
              />
            )}
            {sourcesLoaded &&
              sourceRows.map(({ type, name, icon, detail, actions, configure }) => {
                const shared = {
                  leading: <BrandIcon icon={icon} />,
                  title: name,
                  detail,
                  actions: <SettingsRowActions subject={name} actions={actions} />,
                }
                return configure ? (
                  <ActivityRow key={type} {...shared} onOpen={configure} />
                ) : (
                  <ActivityRow key={type} readOnly {...shared} />
                )
              })}
          </SettingsList>
        )
      )}
      {editing && (
        <LiveSearchPolicyModal
          key={editing.connectorType}
          organizationId={organization.id}
          integration={editing}
          onClose={() => setEditing(null)}
        />
      )}
      <OrganizationSlackAccountSetup />
      {addingSecrets && (
        <GenericSecretSourceModal
          organizationId={organization.id}
          source={null}
          onClose={() => setAddingSecrets(false)}
        />
      )}
      <ChipConfirmModal
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null)
        }}
        title={`Remove ${removing ? LIVE_SEARCH_SOURCE_TYPES.find(([type]) => type === removing)?.[1].name : ''} source`}
        text='Members can no longer search this source'
        confirm={{
          label: 'Remove source',
          variant: 'destructive',
          pendingLabel: 'Removing…',
          onClick: async () => {
            if (!removing) return
            await update.mutateAsync({
              organizationId: organization.id,
              connectorType: removing,
              approved: false,
            })
          },
        }}
      />
      {adding && (
        <AddOrganizationSourceModal
          sources={availableToAdd}
          descriptions={Object.fromEntries(
            availableToAdd.map(({ type, access }) => [
              type,
              type === GENERIC_SECRETS_SOURCE_TYPE
                ? 'Organization or member secrets'
                : type === 'github'
                  ? 'GitHub App repositories'
                  : type === 'gitlab'
                    ? 'Connections and permissions'
                    : access.admin
                      ? 'Service account or member accounts'
                      : 'Member accounts',
            ])
          )}
          pending={update.isPending}
          ready={availability.isIntegrationAvailabilityReady}
          feedback={
            accounts.error ? (
              <SettingsQueryErrorState
                error={accounts.error}
                fallback="Couldn't check account availability"
                isRetrying={accounts.isFetching}
                onRetry={() => void accounts.refetch()}
              />
            ) : null
          }
          onClose={() => setAdding(false)}
          onSelect={(type, mode) => {
            if (type === GENERIC_SECRETS_SOURCE_TYPE) {
              setAdding(false)
              setAddingSecrets(true)
              return
            }
            if (type === 'gitlab' || !LIVE_SEARCH_SERVICE_PROVIDERS.includes(type)) {
              update.mutate(
                {
                  organizationId: organization.id,
                  connectorType: type,
                  approved: true,
                  policy: defaultLiveSearchPolicy(type),
                },
                {
                  onSuccess: () => {
                    setAdding(false)
                    if (type === 'gitlab') router.push(routes.searchProvider(type))
                    if (type === 'slack') void setConnectedAccounts('slack')
                  },
                  onError: toastUpdateError("Couldn't add source"),
                }
              )
              return
            }
            setAdding(false)
            setEditing({
              connectorType: type,
              approved: false,
              policy: {
                ...defaultLiveSearchPolicy(type),
                accessMode: mode === 'admin' || type === 'github' ? 'service_account' : 'member',
              },
            })
          }}
        />
      )}
    </SettingsPanel>
  )
}
