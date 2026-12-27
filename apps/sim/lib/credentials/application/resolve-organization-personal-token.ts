import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { requireAssistantToolAccess } from '@/lib/assistant-actions/catalog'
import { recordProjectedUseCaseAuditEntries } from '@/lib/core/application'
import { authorizeOrganizationAttempt } from '@/lib/core/application/attempt-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  isManagedCredentialGroupBindingLive,
  loadManagedCredentialGroupBinding,
} from '@/lib/credential-groups/credentials'
import {
  CREDENTIAL_GROUP_PROVIDER_IDS,
  findCredentialGroupProviderFromProviderId,
  getCredentialGroupProviderService,
} from '@/lib/credential-groups/providers'
import { resolveManagedOAuthToken } from '@/lib/credentials/managed-oauth'
import { getOwnOrganizationManagedOAuthCredentials } from '@/lib/credentials/organization-managed'
import { customMcpSourceKey } from '@/lib/custom-mcp/tool-policy'
import { SEARCH_CONNECTORS } from '@/lib/knowledge/connectors/search-connectors'
import {
  LIVE_SEARCH_SOURCE_TYPES,
  liveSearchSavedMemberProvider,
} from '@/lib/knowledge/live/source-catalog'
import { providerIdsForService } from '@/lib/oauth/utils'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'

/** Search's organization delegation can use only the member's currently available personal grant. */
const organizationPersonalCredentialOperation = defineOrganizationOperation({
  id: 'credentials.organization.personal.use',
  contentDelivery: 'none',
  minimumRole: 'member',
  principalKinds: ['organization_delegated'],
  delegatedServices: ['copilot'],
  delegationAudience: 'sim:knowledge',
  capability: 'integrations.manage',
})

export interface ResolveOrganizationPersonalTokenInput {
  organizationId: string
  credentialId: string
  expectedProviderId: string
  requiredScopes: string[]
  toolId: string
}

/** Reauthorizes ownership, organization policy and enrollment immediately before token resolution. */
export const resolveOrganizationPersonalToken = {
  operation: organizationPersonalCredentialOperation,
  async execute({
    principal,
    input,
  }: {
    principal: Principal
    input: ResolveOrganizationPersonalTokenInput
  }) {
    const context = await authorizeOrganizationAttempt(
      principal,
      organizationPersonalCredentialOperation,
      input
    )
    const binding = await loadManagedCredentialGroupBinding(input.credentialId)
    if (
      !binding ||
      binding.organizationId !== context.organizationId ||
      binding.workspaceId ||
      !isManagedCredentialGroupBindingLive(binding) ||
      !providerIdsForService(input.expectedProviderId).includes(binding.providerId)
    ) {
      throw new OrchestrationError(
        'forbidden',
        'Select your own active connected account for this integration.'
      )
    }
    await requireAssistantToolAccess(
      { ...context, grants: principalHoldsGrants(principal, context.userId) },
      binding.providerId,
      input.toolId
    )
    const owned = (
      await getOwnOrganizationManagedOAuthCredentials({
        organizationId: context.organizationId,
        userId: context.userId,
        credentialId: input.credentialId,
      })
    ).some((account) => account.providerId === binding.providerId)
    if (!owned)
      throw new OrchestrationError(
        'forbidden',
        'Assistant can only use your own connected account for this integration.'
      )
    const token = await resolveManagedOAuthToken({
      ...input,
      expectedProviderId: binding.providerId,
    })
    recordProjectedUseCaseAuditEntries(
      organizationPersonalCredentialOperation,
      null,
      principal,
      undefined,
      [
        {
          action: AuditAction.CREDENTIAL_ACCESSED,
          resourceType: AuditResourceType.CREDENTIAL,
          resourceId: input.credentialId,
          description: `Accessed personal organization credential for ${binding.providerId}`,
          metadata: {
            provider: binding.providerId,
            toolId: input.toolId,
            credentialType: 'managed_oauth',
          },
        },
      ],
      context.organizationId
    )
    return { ...token, credentialType: 'managed_oauth' as const }
  },
}

const organizationPersonalConnectionOperation = defineOrganizationOperation({
  id: 'credentials.organization.personal.prepareConnection',
  contentDelivery: 'none',
  minimumRole: 'member',
  principalKinds: ['organization_delegated'],
  delegatedServices: ['copilot'],
  delegationAudience: 'sim:knowledge',
  capability: 'integrations.manage',
})

/** Resolves an exact currently eligible connection control, including reconnects on later pages. */
export const prepareOrganizationPersonalConnection = {
  operation: organizationPersonalConnectionOperation,
  async execute({
    principal,
    input,
  }: {
    principal: Principal
    input: { organizationId: string; providerName: string; credentialId?: string }
  }) {
    const context = await authorizeOrganizationAttempt(
      principal,
      organizationPersonalConnectionOperation,
      input
    )
    const requested = input.providerName.toLowerCase().trim()
    const connector = SEARCH_CONNECTORS.find((entry) =>
      [
        entry.providerId,
        entry.type,
        entry.meta.name,
        ...providerIdsForService(entry.providerId),
      ].some((name) => name.toLowerCase() === requested)
    )
    const saved = LIVE_SEARCH_SOURCE_TYPES.find(([type, meta]) => {
      const providerId = liveSearchSavedMemberProvider(type)
      return (
        providerId && [type, meta.name, providerId].some((name) => name.toLowerCase() === requested)
      )
    })
    const provider = connector
      ? findCredentialGroupProviderFromProviderId(connector.providerId)
      : CREDENTIAL_GROUP_PROVIDER_IDS.find((id) =>
          [id, getCredentialGroupProviderService(id).name].some(
            (name) => name.toLowerCase() === requested
          )
        )
    const { listPersonalSearchIntegrations } =
      await import('@/ee/sim-search/application/personal-search-integrations')
    const list = (connectorType: string | undefined) =>
      listPersonalSearchIntegrations.execute({
        principal,
        input: { organizationId: context.organizationId, connectorType },
      })
    if (provider || saved) {
      const inventory = await list(connector?.type ?? saved?.[0] ?? provider ?? undefined)
      const target = input.credentialId
        ? inventory.connections
            .flatMap((connection) => connection.accounts)
            .find((account) => account.credentialId === input.credentialId)?.action
        : inventory.available[0]?.target
      if (target)
        return {
          provider:
            connector?.meta.name ??
            saved?.[1].name ??
            (provider ? getCredentialGroupProviderService(provider).name : input.providerName),
          providerId:
            connector?.providerId ?? (saved ? liveSearchSavedMemberProvider(saved[0]) : provider),
          target,
        }
    }
    /** A custom source may be named after a built-in one the organization does not use. */
    const { listCustomSources } = await import('@/ee/sim-search/lib/custom-sources/store')
    const source = (await listCustomSources(context.organizationId, context.userId)).find(
      ({ sourceId, name, status }) =>
        status === 'on' &&
        [name, customMcpSourceKey(sourceId)].some(
          (value) => value.toLowerCase().trim() === requested
        )
    )
    if (source) {
      const { available, connections } = await list(customMcpSourceKey(source.sourceId))
      const target = [
        ...available.map((entry) => entry.target),
        ...connections.flatMap(({ accounts }) => accounts.map(({ action }) => action)),
      ].find((entry) => !input.credentialId || entry?.credentialId === input.credentialId)
      if (target) return { provider: source.name, providerId: target.provider, target }
    }
    throw new OrchestrationError(
      'validation',
      provider || saved
        ? 'No connection action is currently available. Check your integration connection status.'
        : 'This integration is unavailable in Assistant.'
    )
  },
}
