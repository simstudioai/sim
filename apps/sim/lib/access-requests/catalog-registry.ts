import {
  type AccessRequestCatalog,
  type AccessRequestCatalogItem,
  type AccessRequestModelItem,
  type AccessRequestTarget,
  type AccessRequestToolItem,
  createAccessRequestCatalog,
} from '@/lib/access-requests/targets'
import { getBlockVisibility } from '@/lib/core/config/block-visibility'
import { env } from '@/lib/core/config/env'
import { getAllowedIntegrationsFromEnv } from '@/lib/core/config/env-flags'
import {
  isModelProviderAllowlisted,
  isModelProviderHidden,
} from '@/lib/core/config/model-providers'
import { isOllamaReachable } from '@/lib/core/utils/urls'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import {
  isIntegrationDeploymentAvailableForVisibility,
  isOAuthServiceDeploymentAvailable,
} from '@/lib/integrations/availability.server'
import { LIVE_SEARCH_SOURCE_TYPES } from '@/lib/knowledge/live/source-catalog'
import { listOrganizationSearchApprovals } from '@/lib/knowledge/search/integration-policy'
import { isAccessControlAllowlistRow } from '@/lib/permission-groups/block-access'
import { listUnavailableFeatures } from '@/lib/permission-groups/feature-availability'
import { toAccessControlAllowlist } from '@/lib/permission-groups/integration-allowlist'
import { MODEL_VENDORS } from '@/lib/permission-groups/model-vendors'
import { getBlockRegistry } from '@/blocks/registry'
import { isHiddenUnder } from '@/blocks/visibility/context'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import { getStaticProviderModels, PROVIDER_DEFINITIONS } from '@/providers/models'
import { filterBlacklistedModels } from '@/providers/utils'
import { getToolMetadata } from '@/tools/metadata'

export interface AccessRequestCatalogContext {
  /** The person the catalog is shown to; absent for an organization API key. */
  userId?: string
  organizationId: string
  workspaceId: string | null
}

function isProviderDeploymentAvailable(providerId: string): boolean {
  if (providerId === 'ollama') return isOllamaReachable()
  if (providerId === 'vllm') return Boolean(env.VLLM_BASE_URL?.trim())
  if (providerId === 'litellm') return Boolean(env.LITELLM_BASE_URL?.trim())
  return true
}

/**
 * Public, built-in choices available to an already-authorized viewer. No custom block, credential,
 * sandbox, or tenant model names are read. The permission group is intentionally not applied here:
 * callers compare it with this deployment ceiling to distinguish requestable restrictions.
 */
export async function loadAccessRequestRegistryCatalog(
  context: AccessRequestCatalogContext,
  targetKind?: AccessRequestTarget['kind']
): Promise<AccessRequestCatalog> {
  const needsBlocks = !targetKind || targetKind === 'integration' || targetKind === 'tool'
  const needsTools = !targetKind || targetKind === 'tool'
  const [visibility, credentialGroupsAvailable] = needsBlocks
    ? await Promise.all([
        getBlockVisibility({
          ...(context.userId ? { userId: context.userId } : {}),
          orgId: context.organizationId,
          workspaceId: context.workspaceId,
        }),
        isScopedCredentialGroupsAvailable({
          kind: 'organization',
          organizationId: context.organizationId,
        }),
      ])
    : [null, false]
  const allowedIntegrations = toAccessControlAllowlist(getAllowedIntegrationsFromEnv())
  const integrations: AccessRequestCatalogItem[] = []
  const tools = new Map<string, AccessRequestToolItem>()
  const ambiguousTools = new Set<string>()

  if (needsBlocks) {
    for (const item of [
      { id: 'loop', label: 'Loop' },
      { id: 'parallel', label: 'Parallel' },
    ]) {
      if (allowedIntegrations === null || allowedIntegrations.has(item.id)) integrations.push(item)
    }
  }

  for (const block of needsBlocks ? Object.values(getBlockRegistry()) : []) {
    if (
      block.type.startsWith('custom_block_') ||
      !isAccessControlAllowlistRow(block.type) ||
      (visibility && isHiddenUnder(visibility, block)) ||
      (block.type === 'credential_group' && !credentialGroupsAvailable) ||
      (allowedIntegrations !== null && !allowedIntegrations.has(block.type)) ||
      (visibility && !isIntegrationDeploymentAvailableForVisibility(block.type, visibility))
    ) {
      continue
    }
    integrations.push({ id: block.type, label: block.name })
    for (const toolId of needsTools ? (block.tools?.access ?? []) : []) {
      if (ambiguousTools.has(toolId)) continue
      const existing = tools.get(toolId)
      if (existing && existing.integrationId !== block.type) {
        tools.delete(toolId)
        ambiguousTools.add(toolId)
        continue
      }
      const metadata = getToolMetadata(toolId)
      if (!metadata) continue
      tools.set(toolId, {
        id: toolId,
        label: `${block.name}: ${metadata.name || toolId}`,
        integrationId: block.type,
      })
    }
  }

  const providers: AccessRequestCatalogItem[] = []
  const models: AccessRequestModelItem[] = []
  for (const provider of !targetKind || targetKind === 'provider' || targetKind === 'model'
    ? Object.values(PROVIDER_DEFINITIONS)
    : []) {
    if (isModelProviderHidden(provider.id) || !isProviderDeploymentAvailable(provider.id)) continue
    providers.push({ id: provider.id, label: provider.name })
    if (targetKind === 'provider') continue
    const availableModelIds = filterBlacklistedModels(
      getStaticProviderModels(provider.id)
        .filter((model) => model.sunset?.status !== 'deprecated')
        .map((model) => model.id)
    )
    for (const id of availableModelIds) models.push({ id, label: id, providerId: provider.id })
  }

  if (!targetKind || targetKind === 'provider') {
    providers.push(
      ...MODEL_VENDORS.filter(({ id }) => isModelProviderAllowlisted(id)).map(({ id, name }) => ({
        id,
        label: name,
      }))
    )
  }

  const knowledgeConnectors = (
    !targetKind || targetKind === 'knowledge_connector'
      ? Object.values(CONNECTOR_META_REGISTRY)
      : []
  )
    .filter(
      (connector) =>
        connector.auth.mode !== 'oauth' ||
        Boolean(connector.auth.apiKey) ||
        isOAuthServiceDeploymentAvailable(connector.auth.provider)
    )
    .map((connector) => ({ id: connector.id, label: connector.name }))

  const searchSources =
    !targetKind || targetKind === 'search_source'
      ? LIVE_SEARCH_SOURCE_TYPES.map(([id, { name }]) => ({ id, label: name }))
      : []
  const [unavailableFeatures, searchApprovals] = await Promise.all([
    listUnavailableFeatures(context.organizationId),
    searchSources.length ? listOrganizationSearchApprovals(context.organizationId) : null,
  ])

  return createAccessRequestCatalog({
    integrations,
    providers,
    models,
    tools: [...tools.values()],
    knowledgeConnectors,
    searchSources,
    inactiveSearchSources: searchSources
      .filter(({ id }) => searchApprovals?.get(id) !== true)
      .map(({ id }) => id),
    unavailableFeatures,
  })
}
