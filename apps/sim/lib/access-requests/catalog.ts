import type { AccessRequestCatalogContext } from '@/lib/access-requests/catalog-registry'
import {
  type AccessRequestCatalog,
  type AccessRequestTarget,
  createAccessRequestCatalog,
} from '@/lib/access-requests/targets'
import {
  isChatEnabled,
  isHosted,
  isInboxEnabled,
  isInvitationsDisabled,
  isPublicApiDisabled,
  isSandboxesEnabled,
  isSsoEnabled,
} from '@/lib/core/config/env-flags'
import { LIVE_SEARCH_PROVIDER_IDS } from '@/lib/knowledge/search/live-provider-catalog'
import { listUnavailableFeatures } from '@/lib/permission-groups/feature-availability'
import { PLATFORM_FEATURES } from '@/lib/permission-groups/features'
import { FILE_SHARE_AUTH_TYPES } from '@/lib/permission-groups/fields'

/** Small navigation and credit-limit checks never load or enumerate the integration registries. */
export async function loadAccessRequestCatalog(
  context: AccessRequestCatalogContext,
  targetKind?: AccessRequestTarget['kind']
): Promise<AccessRequestCatalog> {
  if (
    targetKind &&
    [
      'feature',
      'usage_limit',
      'workspace_usage_limit',
      'file_share_auth',
      'chat_deploy_auth',
    ].includes(targetKind)
  )
    return createAccessRequestCatalog({
      integrations: [],
      providers: [],
      models: [],
      tools: [],
      knowledgeConnectors: [],
      unavailableFeatures: await listUnavailableFeatures(context.organizationId),
    })
  const { loadAccessRequestRegistryCatalog } =
    await import('@/lib/access-requests/catalog-registry')
  return loadAccessRequestRegistryCatalog(context, targetKind)
}

/** Enumerates public targets; scope, role, current policy, usage, and pending state remain caller-owned. */
export function listAccessRequestTargets(catalog: AccessRequestCatalog): AccessRequestTarget[] {
  return [
    ...PLATFORM_FEATURES.map((feature): AccessRequestTarget => ({
      kind: 'feature',
      configKey: feature.configKey,
    })),
    ...[...catalog.integrations.keys()].map((id): AccessRequestTarget => ({
      kind: 'integration',
      id,
    })),
    ...[...catalog.providers.keys()].map((id): AccessRequestTarget => ({ kind: 'provider', id })),
    ...[...catalog.models.values()].map(({ id }): AccessRequestTarget => ({ kind: 'model', id })),
    ...[...catalog.tools.keys()].map((id): AccessRequestTarget => ({ kind: 'tool', id })),
    ...[...catalog.knowledgeConnectors.keys()].map((id): AccessRequestTarget => ({
      kind: 'knowledge_connector',
      id,
    })),
    ...LIVE_SEARCH_PROVIDER_IDS.filter(
      (id) => catalog.searchSources.has(id) && !catalog.inactiveSearchSources.has(id)
    ).map((id): AccessRequestTarget => ({ kind: 'search_source', id })),
    ...FILE_SHARE_AUTH_TYPES.map((id): AccessRequestTarget => ({ kind: 'file_share_auth', id })),
    ...FILE_SHARE_AUTH_TYPES.map((id): AccessRequestTarget => ({ kind: 'chat_deploy_auth', id })),
    { kind: 'usage_limit', id: 'member' },
    { kind: 'workspace_usage_limit', id: 'workspace' },
  ]
}

/** Group edits cannot enable a deployment-disabled feature or sharing authentication mode. */
export function getAccessRequestDeploymentUnavailableReason(
  target: AccessRequestTarget
): string | null {
  if (
    (target.kind === 'file_share_auth' || target.kind === 'chat_deploy_auth') &&
    target.id === 'sso' &&
    !isSsoEnabled
  ) {
    return 'SSO is not available on this deployment.'
  }
  if (target.kind === 'workspace_usage_limit' && !isHosted)
    return 'Workspace credit budgets are unavailable for this deployment.'
  if (target.kind !== 'feature') return null
  const disabled =
    (target.configKey === 'hideCopilot' && !isChatEnabled) ||
    (target.configKey === 'hideInboxTab' && !isInboxEnabled) ||
    (target.configKey === 'hideSandboxesTab' && !isSandboxesEnabled) ||
    (target.configKey === 'disableInvitations' && isInvitationsDisabled) ||
    (target.configKey === 'disablePublicApi' && isPublicApiDisabled)
  return disabled
    ? 'This feature is turned off for this deployment. An organization permission change cannot enable it.'
    : null
}
