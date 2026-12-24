'use client'

import { useState } from 'react'
import { Chip, ChipLink, toast } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { SettingsPanel } from '@/components/settings/settings-panel'
import type {
  SearchIntegrationApproval,
  SearchSourceAudience,
} from '@/lib/api/contracts/knowledge/search-integrations'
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
import {
  isLiveSearchProviderId,
  type LiveSearchProviderId,
} from '@/lib/knowledge/search/live-provider-catalog'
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
import { IntegrationTile } from '@/app/workspace/[workspaceId]/integrations/components/integrations-showcase'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { LiveSearchPolicyModal } from '@/ee/sim-search/components/integrations/live-search-policy-modal'
import { LoseSourceModal } from '@/ee/sim-search/components/integrations/lose-source-modal'
import {
  SearchSourceAudienceModal,
  searchSourceHoldersHref,
  useSearchSourceAudiences,
} from '@/ee/sim-search/components/integrations/source-audience'
import {
  useSearchIntegrations,
  useUpdateSearchIntegration,
} from '@/ee/sim-search/hooks/search-integrations'
import { useOrganizationAccounts } from '@/hooks/queries/organization-accounts'
import { useOrganizationSecretSource } from '@/hooks/queries/organization-secrets'
import { usePermissionConfig } from '@/hooks/use-permission-config'

export function LiveSearchSettings() {
  const { organization, viewer, searchAccess } = useOrganizationContext()
  const policies = useSearchIntegrations(organization.id)
  const secrets = useOrganizationSecretSource(organization.id)
  const accounts = useOrganizationAccounts(viewer.isAdmin ? organization.id : undefined)
  const update = useUpdateSearchIntegration()
  const availability = usePermissionConfig()
  const router = useRouter()
  const [search, setSearch] = useSettingsSearch()
  const [editing, setEditing] = useState<SearchIntegrationApproval | null>(null)
  const [losing, setLosing] = useState<{
    action: 'remove' | 'limit'
    type: LiveSearchProviderId
  } | null>(null)
  const [adding, setAdding] = useState(false)
  const audiences = useSearchSourceAudiences()
  /** The source whose audience is being chosen: `null` audience while it is being added. */
  const [choosingAudience, setChoosingAudience] = useState<{
    type: LiveSearchProviderId
    audience: SearchSourceAudience | null
  } | null>(null)
  const [addingSecrets, setAddingSecrets] = useState(false)
  const [, setConnectedAccounts] = useQueryState(
    connectedAccountsParam.key,
    connectedAccountsParam.parser
  )
  if (!viewer.isAdmin) return null

  const added =
    policies.data?.filter((row) => row.approved && LIVE_SEARCH_SCOPE_FIELDS[row.connectorType]) ??
    []
  const visible = added.filter((integration) =>
    LIVE_SEARCH_SOURCE_TYPES.some(
      ([type, meta]) =>
        type === integration.connectorType && meta.name.toLowerCase().includes(search.toLowerCase())
    )
  )
  const secretSource = secrets.data?.source
  const showSecrets =
    secretSource && GENERIC_SECRETS_META.name.toLowerCase().includes(search.toLowerCase())
  const availableToAdd = [
    ...LIVE_SEARCH_SOURCE_TYPES.filter(
      ([type]) =>
        (type !== 'zoom' ||
          policies.data?.some((row) => row.connectorType === type && row.available !== false)) &&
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
        availableMcpConnectors: accounts.data?.availableMcpConnectors,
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
  const addSource = (type: string, audience?: SearchSourceAudience) =>
    update.mutate(
      {
        organizationId: organization.id,
        connectorType: type,
        approved: true,
        policy: defaultLiveSearchPolicy(type),
        audience,
      },
      {
        onSuccess: () => {
          setAdding(false)
          setChoosingAudience(null)
          if (type === 'gitlab') router.push(routes.searchProvider(type))
          if (type === 'slack') void setConnectedAccounts('slack')
        },
        onError: (error) => {
          if (!audience) toast.error(error.message)
        },
      }
    )

  return (
    <SettingsPanel
      actions={[
        {
          text: 'Add source',
          icon: Plus,
          variant: 'primary',
          disabled: !policies.data || !secrets.data || !availableToAdd.length || update.isPending,
          onSelect: () => setAdding(true),
        },
      ]}
      search={{ value: search, onChange: setSearch, placeholder: 'Search sources' }}
    >
      {accounts.data && (
        <AssistantAccountIntegrations
          organizationId={organization.id}
          search={search}
          data={accounts.data}
          policies={policies.error ? undefined : policies.data}
          admin
        />
      )}
      {policies.error || secrets.error ? (
        <SettingsQueryErrorState
          error={policies.error ?? secrets.error}
          fallback='Could not load sources'
          isRetrying={policies.isFetching || secrets.isFetching}
          onRetry={() => {
            void policies.refetch()
            void secrets.refetch()
          }}
          variant='inline'
        />
      ) : !policies.data || !secrets.data ? (
        <SettingsEmptyState variant='inline'>Loading sources</SettingsEmptyState>
      ) : added.length === 0 &&
        !secretSource &&
        !search &&
        !(accounts.data && assistantAccountOptions(accounts.data, search).visible.length) ? (
        <SettingsEmptyState>No sources yet</SettingsEmptyState>
      ) : (
        <>
          <div className={RESOURCE_LIST_STACK}>
            {showSecrets && (
              <GenericSecretSourceRow
                organizationId={organization.id}
                source={secretSource}
                admin
              />
            )}
            {visible.map((integration) => {
              const [type, meta] = LIVE_SEARCH_SOURCE_TYPES.find(
                ([sourceType]) => sourceType === integration.connectorType
              )!
              const serviceAccount =
                type === 'gitlab' || integration.policy?.accessMode === 'service_account'
              const memberProvider = liveSearchMemberAccountProvider(type)
              const mcpProvider = liveSearchMcpConnector(type)
              const group = accounts.data?.credentialGroup
              const slackOption = group?.options.find((option) => option.provider === 'slack')
              const needsSlackSetup =
                type === 'slack' &&
                accounts.data &&
                (group?.status !== 'active' ||
                  slackOption?.status !== 'active' ||
                  slackOption.configurationStatus !== 'ready' ||
                  !hasSlackSearchUserScopes(slackOption.requiredScopes))
              const needsMemberSetup =
                integration.available !== false &&
                accounts.data &&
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
              const restricted = audiences.offered && audiences.audienceOf(type) === 'granted'
              return (
                <SettingsResourceRow
                  key={type}
                  iconVariant='custom'
                  icon={<IntegrationTile blockType={type} icon={meta.icon} />}
                  title={meta.name}
                  description={
                    integration.available === false
                      ? 'Currently unavailable'
                      : needsSlackSetup
                        ? 'Member accounts · Verify Search permissions'
                        : restricted
                          ? `${scope} · Only people with a grant`
                          : scope
                  }
                  trailing={
                    <div className='flex gap-2'>
                      {serviceAccount && (
                        <ChipLink href={routes.searchProvider(type)}>
                          {type === 'github' ? 'Repositories' : 'Connections'}
                        </ChipLink>
                      )}
                      {type === 'slack' && (
                        <Chip onClick={() => void setConnectedAccounts('slack')}>
                          {needsSlackSetup ? 'Verify permissions' : 'Slack app'}
                        </Chip>
                      )}
                      {needsMemberSetup && (
                        <Chip
                          disabled={update.isPending}
                          onClick={() =>
                            update.mutate(
                              {
                                organizationId: organization.id,
                                connectorType: type,
                                approved: true,
                                policy: integration.policy ?? defaultLiveSearchPolicy(type),
                              },
                              {
                                onSuccess: () => toast.success('Source settings saved'),
                                onError: (error) => toast.error(error.message),
                              }
                            )
                          }
                        >
                          Set up accounts
                        </Chip>
                      )}
                      {LIVE_SEARCH_SERVICE_PROVIDERS.includes(type) && type !== 'gitlab' && (
                        <Chip onClick={() => setEditing(integration)}>Configure</Chip>
                      )}
                      <RowActionsMenu
                        label={`${meta.name} source actions`}
                        actions={[
                          ...(audiences.offered && audiences.groups.data
                            ? [
                                {
                                  label: 'Change who can use it',
                                  disabled: update.isPending,
                                  onSelect: () => {
                                    update.reset()
                                    setChoosingAudience({
                                      type,
                                      audience: audiences.audienceOf(type),
                                    })
                                  },
                                },
                              ]
                            : []),
                          ...(restricted
                            ? [
                                {
                                  label: 'View grants',
                                  onSelect: () =>
                                    router.push(searchSourceHoldersHref(organization.id, type)),
                                },
                              ]
                            : []),
                          {
                            label: 'Remove source',
                            destructive: true,
                            disabled: update.isPending,
                            onSelect: () => setLosing({ action: 'remove', type }),
                          },
                        ]}
                      />
                    </div>
                  }
                />
              )
            })}
          </div>
          {audiences.offered && audiences.groups.isLoadingError && (
            <SettingsQueryErrorState
              error={audiences.groups.error}
              fallback='Could not load who can use each source'
              isRetrying={audiences.groups.isFetching}
              onRetry={() => void audiences.groups.refetch()}
              variant='inline'
            />
          )}
          {search &&
            visible.length === 0 &&
            !showSecrets &&
            !(accounts.data && assistantAccountOptions(accounts.data, search).visible.length) && (
              <SettingsEmptyState variant='inline'>No matching sources</SettingsEmptyState>
            )}
        </>
      )}
      {editing && (
        <LiveSearchPolicyModal
          key={editing.connectorType}
          organizationId={organization.id}
          integration={editing}
          onClose={() => setEditing(null)}
        />
      )}
      {choosingAudience && (
        <SearchSourceAudienceModal
          key={choosingAudience.type}
          type={choosingAudience.type}
          audience={choosingAudience.audience}
          pending={update.isPending}
          error={update.error?.message}
          onClose={() => setChoosingAudience(null)}
          onSave={(audience) => {
            if (choosingAudience.audience === null) {
              addSource(choosingAudience.type, audience)
              return
            }
            if (audience === 'granted') {
              setChoosingAudience(null)
              setLosing({ action: 'limit', type: choosingAudience.type })
              return
            }
            update.mutate(
              {
                organizationId: organization.id,
                connectorType: choosingAudience.type,
                approved: true,
                audience,
              },
              {
                onSuccess: () => {
                  setChoosingAudience(null)
                  toast.success('Source settings saved')
                },
              }
            )
          }}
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
      {losing && (
        <LoseSourceModal
          key={losing.type}
          action={losing.action}
          organizationId={organization.id}
          type={losing.type}
          onClose={() => setLosing(null)}
        />
      )}
      {adding && (
        <AddOrganizationSourceModal
          sources={availableToAdd}
          compact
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
                fallback='Could not check account availability'
                isRetrying={accounts.isFetching}
                onRetry={() => void accounts.refetch()}
                variant='inline'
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
            if (!isLiveSearchProviderId(type)) return
            if (type === 'gitlab' || !LIVE_SEARCH_SERVICE_PROVIDERS.includes(type)) {
              if (!audiences.offered) {
                addSource(type)
                return
              }
              update.reset()
              setAdding(false)
              setChoosingAudience({ type, audience: null })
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
