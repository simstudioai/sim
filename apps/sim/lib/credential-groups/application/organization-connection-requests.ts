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
} from '@/lib/credential-groups/application/workspace-access-policy'
import {
  type ConnectionRequestPolicy,
  type ConnectionRequestPolicyInput,
  connectionRequestPolicySchema,
} from '@/lib/credential-groups/connection-request-policy'
import {
  ConnectionRequestPolicyConflictError,
  loadConnectionRequestPolicy,
  writeConnectionRequestPolicy,
} from '@/lib/credential-groups/connection-requests'
import { loadScopedAccountsCredentialListContext } from '@/lib/credential-groups/credentials'
import {
  getCredentialGroupProviderId,
  isCredentialGroupProvider,
} from '@/lib/credential-groups/providers'
import { requireResourcePolicy } from '@/lib/resource-policies/repository'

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
  const [access, stored] = await Promise.all([
    requireResourcePolicy({
      organizationId,
      resourceType: 'credential_group',
      resourceId: group.credentialGroupId,
      codec: organizationAccountAccessPolicyCodec,
    }),
    loadConnectionRequestPolicy(group.credentialGroupId),
  ])
  const accessWorkspaceIds = listOrganizationAccountWorkspaceIds(access.document)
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
  return { group, stored, workspaces, providers }
}

/**
 * Drops workspaces no longer on the Access tab and integrations no longer active. Requests from
 * those are refused anyway; pruning keeps the admin from seeing or re-saving stale choices.
 */
function pruneConnectionRequestPolicy(
  policy: ConnectionRequestPolicy,
  workspaceIds: ReadonlySet<string>,
  providerIds: ReadonlySet<string>
): ConnectionRequestPolicy {
  return {
    ...policy,
    workspaces:
      policy.workspaces.mode === 'all'
        ? policy.workspaces
        : {
            mode: 'selected',
            workspaceIds: policy.workspaces.workspaceIds.filter((id) => workspaceIds.has(id)),
          },
    providers: policy.providers.filter((id) => providerIds.has(id)),
  }
}

export const getOrganizationConnectionRequestPolicy = defineOrganizationAccountsUseCase({
  operation: organizationConnectionRequestOperations.read,
  async execute({ context }) {
    const { stored, workspaces, providers } = await loadConnectionRequestState(
      context.organizationId
    )
    return {
      revision: stored.revision,
      policy:
        stored.policy &&
        pruneConnectionRequestPolicy(
          stored.policy,
          new Set(workspaces.map((entry) => entry.id)),
          new Set(providers.map((provider) => provider.id))
        ),
      workspaces,
      providers,
    }
  },
})

/**
 * Saves the admin's policy. Turning requests on requires every chosen workspace to be on the
 * Access tab and every integration to be active; turning them off never fails on choices that
 * went stale, which are pruned instead.
 */
export const updateOrganizationConnectionRequestPolicy = defineOrganizationAccountsUseCase({
  operation: organizationConnectionRequestOperations.update,
  async execute({
    input,
    context,
  }: {
    input: { organizationId: string; revision: number; policy: ConnectionRequestPolicyInput }
    context: OrganizationMembershipContext
  }) {
    const parsed = connectionRequestPolicySchema.safeParse(input.policy)
    if (!parsed.success)
      throw new OrchestrationError(
        'validation',
        parsed.error.issues[0]?.message ?? 'Connection request settings are invalid'
      )
    const { group, workspaces, providers } = await loadConnectionRequestState(
      context.organizationId
    )
    const workspaceIds = new Set(workspaces.map((entry) => entry.id))
    const providerIds = new Set(providers.map((provider) => provider.id))
    const next = parsed.data
    if (next.enabled) {
      if (next.providers.some((provider) => !providerIds.has(provider)))
        throw new OrchestrationError(
          'validation',
          'Every integration must be an active integration in this organization'
        )
      if (
        next.workspaces.mode === 'selected' &&
        next.workspaces.workspaceIds.some((workspaceId) => !workspaceIds.has(workspaceId))
      )
        throw new OrchestrationError(
          'validation',
          'Every workspace must already be allowed on the Access tab'
        )
    }
    const policy = next.enabled
      ? next
      : pruneConnectionRequestPolicy(next, workspaceIds, providerIds)
    try {
      const revision = await writeConnectionRequestPolicy({
        credentialGroupId: group.credentialGroupId,
        expectedRevision: input.revision,
        policy,
        actorUserId: context.userId,
      })
      return { credentialGroupId: group.credentialGroupId, name: group.name, revision, policy }
    } catch (error) {
      if (error instanceof ConnectionRequestPolicyConflictError)
        throw new OrchestrationError('conflict', error.message)
      throw error
    }
  },
  projectAudit: (result) => ({
    resourceId: result.credentialGroupId,
    resourceName: result.name,
    description: result.policy.enabled
      ? 'Allowed workflows to request account connections'
      : 'Turned off workflow connection requests',
  }),
})
