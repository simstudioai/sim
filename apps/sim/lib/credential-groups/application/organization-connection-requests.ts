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
import type { ConnectionRequestPolicy } from '@/lib/credential-groups/connection-request-policy'
import {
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
  const access = await requireResourcePolicy({
    organizationId,
    resourceType: 'credential_group',
    resourceId: group.credentialGroupId,
    codec: organizationAccountAccessPolicyCodec,
  })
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
  return {
    group,
    workspaces,
    providers,
    workspaceIds: new Set(workspaces.map((entry) => entry.id)),
    providerIds: new Set(providers.map((provider) => provider.id)),
  }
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
    const { group, workspaces, providers, workspaceIds, providerIds } =
      await loadConnectionRequestState(context.organizationId)
    const stored = await loadConnectionRequestPolicy(group.credentialGroupId)
    return {
      revision: stored.revision,
      policy:
        stored.policy && pruneConnectionRequestPolicy(stored.policy, workspaceIds, providerIds),
      workspaces,
      providers,
    }
  },
})

/**
 * Saves the admin's policy, as the route contract parsed it (`connectionRequestPolicySchema`:
 * normalized lists, and non-empty ones when turned on). Turning requests on requires every
 * chosen workspace to be on the Access tab and every integration to be active; turning them off
 * never fails on choices that went stale, which are pruned instead.
 */
export const updateOrganizationConnectionRequestPolicy = defineOrganizationAccountsUseCase({
  operation: organizationConnectionRequestOperations.update,
  async execute({
    input,
    context,
  }: {
    input: { organizationId: string; revision: number; policy: ConnectionRequestPolicy }
    context: OrganizationMembershipContext
  }) {
    const { group, workspaceIds, providerIds } = await loadConnectionRequestState(
      context.organizationId
    )
    const next = input.policy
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
    const revision = await writeConnectionRequestPolicy({
      credentialGroupId: group.credentialGroupId,
      expectedRevision: input.revision,
      policy,
      actorUserId: context.userId,
    })
    return { credentialGroupId: group.credentialGroupId, name: group.name, revision, policy }
  },
  projectAudit: (result) => ({
    resourceId: result.credentialGroupId,
    resourceName: result.name,
    description: result.policy.enabled
      ? 'Allowed workflows to request account connections'
      : 'Turned off workflow connection requests',
  }),
})
