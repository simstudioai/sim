import { db } from '@sim/db'
import { workspace } from '@sim/db/schema'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import type { OrganizationMembershipContext } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { defineOrganizationAccountsUseCase } from '@/lib/credential-groups/application/organization-accounts'
import {
  listOrganizationAccountWorkspaceIds,
  organizationAccountAccessPolicyCodec,
  readWorkflowConnectionRequestPolicy,
  withWorkflowConnectionRequestPolicy,
} from '@/lib/credential-groups/application/workspace-access-policy'
import {
  type ConnectionRequestPolicy,
  connectionRequestPolicySchema,
  normalizeConnectionRequestList,
} from '@/lib/credential-groups/connection-request-policy'
import { loadScopedAccountsCredentialListContext } from '@/lib/credential-groups/credentials'
import {
  getCredentialGroupProviderId,
  isCredentialGroupProvider,
} from '@/lib/credential-groups/providers'
import {
  ResourcePolicyRevisionConflictError,
  requireResourcePolicy,
  writeResourcePolicy,
} from '@/lib/resource-policies/repository'

export const organizationConnectionRequestOperations = {
  read: defineOrganizationOperation({
    id: 'organization_accounts.connection_requests.read',
    contentDelivery: 'none',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
  }),
  update: defineOrganizationOperation({
    id: 'organization_accounts.connection_requests.update',
    contentDelivery: 'none',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
  }),
} as const

async function loadConnectionRequestState(organizationId: string) {
  const group = await loadScopedAccountsCredentialListContext({
    kind: 'organization',
    organizationId,
  })
  if (!group)
    throw new OrchestrationError('not_found', 'Organization connected accounts are not configured')
  const policy = await requireResourcePolicy({
    organizationId,
    resourceType: 'credential_group',
    resourceId: group.credentialGroupId,
    codec: organizationAccountAccessPolicyCodec,
  })
  const accessWorkspaceIds = listOrganizationAccountWorkspaceIds(policy.document)
  const workspaces = accessWorkspaceIds.length
    ? await db
        .select({ id: workspace.id, name: workspace.name })
        .from(workspace)
        .where(
          and(
            eq(workspace.organizationId, organizationId),
            inArray(workspace.id, accessWorkspaceIds),
            isNull(workspace.archivedAt)
          )
        )
        .orderBy(asc(workspace.name), asc(workspace.id))
    : []
  const providers = group.options.flatMap((option) =>
    option.status === 'active' && isCredentialGroupProvider(option.provider)
      ? [{ id: getCredentialGroupProviderId(option.provider), label: option.label }]
      : []
  )
  return { group, policy, workspaces, providers }
}

export const getOrganizationConnectionRequestPolicy = defineOrganizationAccountsUseCase({
  operation: organizationConnectionRequestOperations.read,
  async execute({ context }) {
    const { policy, workspaces, providers } = await loadConnectionRequestState(
      context.organizationId
    )
    return {
      revision: policy.revision,
      policy: readWorkflowConnectionRequestPolicy(policy.document),
      workspaces,
      providers,
    }
  },
})

export const updateOrganizationConnectionRequestPolicy = defineOrganizationAccountsUseCase({
  operation: organizationConnectionRequestOperations.update,
  async execute({
    input,
    context,
  }: {
    input: { organizationId: string; revision: number; policy: ConnectionRequestPolicy | null }
    context: OrganizationMembershipContext
  }) {
    const parsed = input.policy
      ? connectionRequestPolicySchema.safeParse({
          ...input.policy,
          emailDomains: normalizeConnectionRequestList(input.policy.emailDomains),
          providers: normalizeConnectionRequestList(input.policy.providers),
          workspaces:
            input.policy.workspaces.mode === 'all'
              ? input.policy.workspaces
              : {
                  mode: 'selected',
                  workspaceIds: [...new Set(input.policy.workspaces.workspaceIds)].sort(),
                },
        })
      : null
    if (parsed && !parsed.success)
      throw new OrchestrationError(
        'validation',
        parsed.error.issues[0]?.message ?? 'Connection request settings are invalid'
      )
    const next = parsed?.data ?? null
    const { group, policy, workspaces, providers } = await loadConnectionRequestState(
      context.organizationId
    )
    if (policy.revision !== input.revision)
      throw new OrchestrationError(
        'conflict',
        'Connection request settings changed. Reload before saving again.'
      )
    if (next) {
      const allowedProviders = new Set(providers.map((provider) => provider.id))
      if (next.providers.some((provider) => !allowedProviders.has(provider)))
        throw new OrchestrationError(
          'validation',
          'Every integration must be an active integration in this organization'
        )
      const allowedWorkspaces = new Set(workspaces.map((entry) => entry.id))
      if (
        next.workspaces.mode === 'selected' &&
        next.workspaces.workspaceIds.some((workspaceId) => !allowedWorkspaces.has(workspaceId))
      )
        throw new OrchestrationError(
          'validation',
          'Every workspace must already be allowed on the Access tab'
        )
    }
    try {
      const written = await writeResourcePolicy({
        organizationId: context.organizationId,
        resourceType: 'credential_group',
        resourceId: group.credentialGroupId,
        codec: organizationAccountAccessPolicyCodec,
        expectedRevision: input.revision,
        document: withWorkflowConnectionRequestPolicy(policy.document, next),
        actorUserId: context.userId,
      })
      return {
        credentialGroupId: group.credentialGroupId,
        name: group.name,
        revision: written.revision,
        policy: readWorkflowConnectionRequestPolicy(written.document),
      }
    } catch (error) {
      if (error instanceof ResourcePolicyRevisionConflictError)
        throw new OrchestrationError(
          'conflict',
          'Connection request settings changed. Reload before saving again.'
        )
      throw error
    }
  },
  projectAudit: (result) => ({
    resourceId: result.credentialGroupId,
    resourceName: result.name,
    description: result.policy?.enabled
      ? 'Allowed workflows to request account connections'
      : 'Turned off workflow connection requests',
  }),
})
