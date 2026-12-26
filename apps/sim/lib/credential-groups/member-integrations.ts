import type { ComponentType } from 'react'
import { INTEGRATION_METADATA } from '@sim/deployment-config/integration-metadata'
import type { SearchIntegrationStatus } from '@/lib/api/contracts/knowledge/search-integrations'
import type { OrganizationAccountsSettings } from '@/lib/api/contracts/organization-accounts'
import { assistantSearchSourceForProvider } from '@/lib/assistant-actions/providers'
import { CREDENTIAL_GROUP_ACCOUNTS_PER_PROVIDER_LIMIT } from '@/lib/credential-groups/limits'
import { managedMcpAccountLimit } from '@/lib/credential-groups/managed-mcp-connectors'
import {
  findCredentialGroupProviderFromProviderId,
  getCredentialGroupProviderId,
  getCredentialGroupProviderService,
} from '@/lib/credential-groups/providers'
import { hasSlackSearchUserScopes } from '@/lib/credential-groups/slack-managed-user-scopes'
import { getIntegrationsForCredentialProvider } from '@/lib/integrations/credential-display'
import { LIVE_SEARCH_SCOPE_FIELDS } from '@/lib/knowledge/live/policy-schema'
import {
  LIVE_SEARCH_SOURCE_TYPES,
  liveSearchMcpConnector,
  liveSearchMemberAccountProvider,
  liveSearchSavedMemberProvider,
} from '@/lib/knowledge/live/source-catalog'

const SEARCH_ACCOUNT_PROVIDERS = new Set([
  'slack',
  ...LIVE_SEARCH_SOURCE_TYPES.flatMap(([source]) => {
    const provider = liveSearchMemberAccountProvider(source)
    return provider ? [provider] : []
  }),
])

export function assistantAccountOptions(data: OrganizationAccountsSettings, search: string) {
  const providers = data.assistantProviders.filter(
    (provider) => !SEARCH_ACCOUNT_PROVIDERS.has(provider)
  )
  const configured =
    data.credentialGroup?.options.filter(
      (option) => !SEARCH_ACCOUNT_PROVIDERS.has(option.provider)
    ) ?? []
  const query = search.trim().toLowerCase()
  const visible = configured.filter((option) =>
    [
      getCredentialGroupProviderService(option.provider).name,
      ...(data.viewerAccounts ?? [])
        .filter((account) => account.optionId === option.id)
        .map((account) => account.displayName),
    ]
      .join(' ')
      .toLowerCase()
      .includes(query)
  )
  return { providers, configured, visible }
}

/**
 * Whether a member can connect an account through this Assistant option now: the group and the
 * option are on and configured, the provider is offered (`providers`, from
 * `assistantAccountOptions`), and an app that searches has its Search policy approved.
 */
export function isAssistantOptionReady(
  data: OrganizationAccountsSettings,
  providers: readonly string[],
  option: CredentialGroupOption,
  policies: SearchIntegrationStatus[] | undefined
): boolean {
  const source = assistantSearchSourceForProvider(getCredentialGroupProviderId(option.provider))
  const policy = source ? policies?.find((entry) => entry.connectorType === source) : undefined
  return (
    data.credentialGroup?.status === 'active' &&
    option.status === 'active' &&
    option.configurationStatus === 'ready' &&
    providers.includes(option.provider) &&
    data.availableProviders.includes(option.provider) &&
    (!source || (policy?.approved === true && policy.available !== false))
  )
}

export interface MemberIntegration {
  id: string
  provider: string
  name: string
  icon: ComponentType<{ className?: string }>
  /** The app's catalog description. */
  description: string
  /** The catalog category it files under (an `IntegrationType`), or null when the catalog has none. */
  category: string | null
  accounts: MemberIntegrationAccount[]
  permissionAccountIds: string[]
  reconnectAccountIds: string[]
  connectionTarget?:
    | { optionId: string }
    | { mcpServerId: string }
    | { savedProviderId: 'jama-service-account' | 'flow-service-account' }
  /**
   * What an `optionId` connection asks the provider for, shown for review before it starts: the
   * OAuth provider id and its scopes.
   */
  consent?: { providerId: string; scopes: readonly string[] }
  ready: boolean
  managed?: boolean
  /** Why it can't be connected, or how access works, once the Search policies have loaded. */
  availability?: string
}

const CATEGORY_BY_NAME: ReadonlyMap<string, string> = new Map(
  INTEGRATION_METADATA.map((integration) => [
    integration.name.toLowerCase(),
    integration.integrationType,
  ])
)

/** The catalog category of an app: its credential's first integration, else the same-named one. */
function catalogCategory(name: string, providerId: string | undefined) {
  const integration = providerId ? getIntegrationsForCredentialProvider(providerId)[0] : undefined
  return integration?.integrationType ?? CATEGORY_BY_NAME.get(name.toLowerCase()) ?? null
}

type CredentialGroupOption = NonNullable<
  OrganizationAccountsSettings['credentialGroup']
>['options'][number]

/** The provider and scopes an option's OAuth connection requests. */
function optionConsent(option: CredentialGroupOption) {
  const service = getCredentialGroupProviderService(option.provider)
  return {
    providerId: service.providerId,
    scopes: ('requiredScopes' in option && option.requiredScopes) || service.scopes,
  }
}

type MemberIntegrationAccount =
  | NonNullable<OrganizationAccountsSettings['viewerAccounts']>[number]
  | NonNullable<OrganizationAccountsSettings['viewerMcpAccounts']>[number]
  | NonNullable<OrganizationAccountsSettings['viewerSavedAccounts']>[number]

/** One member inventory, preserving native grant and managed MCP server identities. */
export function memberIntegrationEntries(
  data: OrganizationAccountsSettings,
  policies: SearchIntegrationStatus[] | undefined
): MemberIntegration[] {
  const group = data.credentialGroup
  const approvals = new Map(policies?.map((policy) => [policy.connectorType, policy]))
  const permissionIds = new Set(
    (data.viewerAccounts ?? [])
      .filter((account) => {
        const provider = findCredentialGroupProviderFromProviderId(account.providerId)
        return provider !== null && data.assistantProviders.includes(provider)
      })
      .map((account) => account.credentialId)
  )
  const mcpProviders = new Map(
    group?.mcpServers.map((server) => [server.id, server.managedConnectorId])
  )
  const entries: MemberIntegration[] = []
  for (const [provider, meta] of LIVE_SEARCH_SOURCE_TYPES) {
    const savedProviderId = liveSearchSavedMemberProvider(provider)
    if (savedProviderId === 'jama-service-account' || savedProviderId === 'flow-service-account') {
      const savedAccounts = (data.viewerSavedAccounts ?? []).filter(
        (account) => account.providerId === savedProviderId
      )
      const approval = approvals.get(provider)
      const ready = approval?.approved === true && approval.available !== false
      if (!savedAccounts.length && !ready) continue
      entries.push({
        id: `source:${provider}`,
        provider,
        name: meta.name,
        icon: meta.icon,
        description: meta.description,
        category: catalogCategory(meta.name, savedProviderId),
        accounts: savedAccounts,
        ready,
        permissionAccountIds: [],
        reconnectAccountIds: ready ? savedAccounts.map((account) => account.credentialId) : [],
        connectionTarget:
          ready && savedAccounts.length < CREDENTIAL_GROUP_ACCOUNTS_PER_PROVIDER_LIMIT
            ? { savedProviderId }
            : undefined,
        availability: !policies
          ? undefined
          : approval?.available === false
            ? 'Currently unavailable'
            : ready
              ? 'Search with your own account'
              : 'Disabled by your organization',
      })
      continue
    }
    const memberProvider =
      provider === 'slack' ? 'slack' : liveSearchMemberAccountProvider(provider)
    const mcp = liveSearchMcpConnector(provider)
    const accounts: MemberIntegrationAccount[] = mcp
      ? (data.viewerMcpAccounts ?? []).filter(
          (account) => mcpProviders.get(account.mcpServerId) === provider
        )
      : (data.viewerAccounts ?? []).filter(
          (account) =>
            findCredentialGroupProviderFromProviderId(account.providerId) === memberProvider
        )
    const approval = approvals.get(provider)
    const available =
      (provider !== 'hubspot' && provider !== 'zoom') ||
      data.availableMcpConnectors.includes(provider)
    const allowed = approval?.approved === true && approval.available !== false && available
    if (!LIVE_SEARCH_SCOPE_FIELDS[provider] || (!accounts.length && !allowed)) continue
    const options =
      group?.options.filter(
        (option) =>
          option.provider === memberProvider &&
          option.status === 'active' &&
          option.configurationStatus === 'ready' &&
          (provider !== 'slack' ||
            (option.provider === 'slack' && hasSlackSearchUserScopes(option.requiredScopes)))
      ) ?? []
    const servers = mcp
      ? (group?.mcpServers.filter(
          (server) => server.managedConnectorId === provider && server.enabled
        ) ?? [])
      : []
    const option = options.find(
      (candidate) =>
        accounts.filter((account) => 'optionId' in account && account.optionId === candidate.id)
          .length < CREDENTIAL_GROUP_ACCOUNTS_PER_PROVIDER_LIMIT
    )
    const server = servers.find(
      (candidate) =>
        accounts.filter(
          (account) => 'mcpServerId' in account && account.mcpServerId === candidate.id
        ).length < managedMcpAccountLimit(candidate.managedConnectorId)
    )
    const providerAvailable =
      mcp !== null || (memberProvider !== null && data.availableProviders.includes(memberProvider))
    const ready =
      allowed &&
      providerAvailable &&
      group?.status === 'active' &&
      (options.length > 0 || servers.length > 0)
    const availability =
      provider === 'gitlab'
        ? 'Access follows project permissions'
        : !policies
          ? undefined
          : approval?.available === false
            ? 'Currently unavailable'
            : !approval?.approved
              ? 'Disabled by your organization'
              : group && group.status !== 'active'
                ? 'Connections are paused by your organization'
                : !providerAvailable
                  ? 'Currently unavailable'
                  : !ready
                    ? 'Not set up by your organization'
                    : approval.policy?.accessMode === 'service_account'
                      ? 'Selected resources you can access'
                      : 'All accessible content'
    entries.push({
      id: `source:${provider}`,
      provider,
      name: meta.name,
      icon: meta.icon,
      description: meta.description,
      category: catalogCategory(
        meta.name,
        memberProvider ? getCredentialGroupProviderId(memberProvider) : undefined
      ),
      accounts,
      ready,
      managed: provider === 'gitlab',
      availability,
      permissionAccountIds: accounts
        .filter((account) => permissionIds.has(account.credentialId))
        .map((account) => account.credentialId),
      reconnectAccountIds: ready
        ? accounts
            .filter((account) =>
              'optionId' in account
                ? options.some((candidate) => candidate.id === account.optionId)
                : 'mcpServerId' in account &&
                  servers.some((candidate) => candidate.id === account.mcpServerId)
            )
            .map((account) => account.credentialId)
        : [],
      connectionTarget: server
        ? { mcpServerId: server.id }
        : option
          ? { optionId: option.id }
          : undefined,
      consent: !server && option ? optionConsent(option) : undefined,
    })
  }
  const { providers, configured } = assistantAccountOptions(data, '')
  for (const provider of new Set(configured.map((option) => option.provider))) {
    const options = configured.filter((option) => option.provider === provider)
    const accounts = (data.viewerAccounts ?? []).filter((account) =>
      options.some((option) => option.id === account.optionId)
    )
    const source = assistantSearchSourceForProvider(getCredentialGroupProviderId(provider))
    const readyOptions = options.filter((option) =>
      isAssistantOptionReady(data, providers, option, policies)
    )
    const target = readyOptions.find(
      (option) =>
        accounts.filter((account) => account.optionId === option.id).length <
        CREDENTIAL_GROUP_ACCOUNTS_PER_PROVIDER_LIMIT
    )
    const service = getCredentialGroupProviderService(provider)
    entries.push({
      id: `app:${provider}`,
      provider,
      name: service.name,
      icon: service.icon,
      description: service.description,
      category: catalogCategory(service.name, service.providerId),
      accounts,
      ready: readyOptions.length > 0,
      availability:
        source && !policies
          ? undefined
          : readyOptions.length
            ? undefined
            : 'Connections unavailable',
      connectionTarget: target ? { optionId: target.id } : undefined,
      consent: target ? optionConsent(target) : undefined,
      permissionAccountIds: accounts
        .filter((account) => permissionIds.has(account.credentialId))
        .map((account) => account.credentialId),
      reconnectAccountIds: accounts
        .filter((account) => readyOptions.some((option) => option.id === account.optionId))
        .map((account) => account.credentialId),
    })
  }
  return entries.sort((left, right) => left.name.localeCompare(right.name))
}
