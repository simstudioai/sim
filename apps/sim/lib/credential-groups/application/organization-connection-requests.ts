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
  organizationAccountPolicyAllowsWorkspace,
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
  const activeProviders = group.options.flatMap((option) =>
    option.status === 'active' && isCredentialGroupProvider(option.provider)
      ? [{ id: getCredentialGroupProviderId(option.provider), label: option.label, option }]
      : []
  )
  return {
    group,
    workspaces,
    providers: activeProviders.map(({ id, label }) => ({ id, label })),
    workspaceIds: new Set(workspaces.map((entry) => entry.id)),
    providerIds: new Set(activeProviders.map((provider) => provider.id)),
    /** Whether the Access tab lets a workspace use an integration, by provider ID. */
    accessAllows: (workspaceId: string, providerId: string) =>
      activeProviders.some(
        ({ id, option }) =>
          id === providerId &&
          isCredentialGroupProvider(option.provider) &&
          organizationAccountPolicyAllowsWorkspace(
            access.document,
            workspaceId,
            `oauth:${option.provider}`
          )
      ),
  }
}

/** The workspaces a policy lets request: its selection, or every workspace on the Access tab. */
function policyWorkspaceIds(
  policy: ConnectionRequestPolicy,
  workspaceIds: ReadonlySet<string>
): string[] {
  return policy.workspaces.mode === 'all' ? [...workspaceIds] : policy.workspaces.workspaceIds
}

/**
 * Whether a request could pass the policy at all: it is on, names a domain, and some chosen
 * workspace may use some chosen integration on the Access tab.
 */
function isConnectionRequestPolicyInEffect(
  policy: ConnectionRequestPolicy | null,
  state: Pick<ConnectionRequestState, 'workspaceIds' | 'accessAllows'>
): boolean {
  if (!policy?.enabled || !policy.emailDomains.length) return false
  const workspaceIds = policyWorkspaceIds(policy, state.workspaceIds)
  return policy.providers.some((providerId) =>
    workspaceIds.some((workspaceId) => state.accessAllows(workspaceId, providerId))
  )
}

type ConnectionRequestState = Awaited<ReturnType<typeof loadConnectionRequestState>>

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
    const state = await loadConnectionRequestState(context.organizationId)
    const stored = await loadConnectionRequestPolicy(state.group.credentialGroupId)
    const policy =
      stored.policy &&
      pruneConnectionRequestPolicy(stored.policy, state.workspaceIds, state.providerIds)
    return {
      revision: stored.revision,
      policy,
      inEffect: isConnectionRequestPolicyInEffect(policy, state),
      workspaces: state.workspaces,
      providers: state.providers,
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
    const state = await loadConnectionRequestState(context.organizationId)
    const { group, workspaceIds, providerIds } = state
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
      const chosenWorkspaceIds = policyWorkspaceIds(next, workspaceIds)
      const unusable = next.providers.find(
        (providerId) =>
          !chosenWorkspaceIds.some((workspaceId) => state.accessAllows(workspaceId, providerId))
      )
      if (unusable)
        throw new OrchestrationError(
          'validation',
          `${state.providers.find((provider) => provider.id === unusable)?.label ?? unusable} is not allowed in any chosen workspace on the Access tab`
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
