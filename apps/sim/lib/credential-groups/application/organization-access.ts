import { db } from '@sim/db'
import { ORGANIZATION_ACCOUNT_POLICY_DOCUMENT_MAX_BYTES } from '@sim/db/credential-group-resource-policies'
import { workspace } from '@sim/db/schema'
import { escapeLikePattern } from '@sim/utils/string'
import { and, asc, eq, ilike, inArray, isNull, notInArray } from 'drizzle-orm'
import type { OrganizationMembershipContext } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { defineOrganizationAccountsUseCase } from '@/lib/credential-groups/application/organization-accounts'
import {
  buildOrganizationAccountAccessPolicy,
  listOrganizationAccountWorkspaceGrants,
  listOrganizationAccountWorkspaceIds,
  organizationAccountAccessPolicyCodec,
} from '@/lib/credential-groups/application/workspace-access-policy'
import { getOrganizationCredentialTypeCatalog } from '@/lib/credential-groups/credential-types'
import { loadScopedAccountsCredentialListContext } from '@/lib/credential-groups/credentials'
import { ORGANIZATION_ACCOUNT_WORKSPACE_SEARCH_LIMIT } from '@/lib/credential-groups/limits'
import {
  type OrganizationAccountWorkspaceGrant,
  organizationAccountWorkspaceGrantsSchema,
} from '@/lib/credential-groups/workspace-grants'
import {
  requireResourcePolicy,
  ResourcePolicyRevisionConflictError,
  writeResourcePolicy,
} from '@/lib/resource-policies/repository'

export const organizationAccountAccessOperations = {
  read: defineOrganizationOperation({
    id: 'organization_accounts.workspace_access.read',
    pageRead: true,
    contentDelivery: 'none',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
  }),
  update: defineOrganizationOperation({
    id: 'organization_accounts.workspace_access.update',
    contentDelivery: 'none',
    minimumRole: 'admin',
    principalKinds: ['session', 'organization_delegated'],
    delegationAudience: 'sim:settings',
    delegatedServices: ['copilot'],
    capability: 'integrations.manage',
  }),
} as const

async function requireGroup(organizationId: string) {
  const group = await loadScopedAccountsCredentialListContext({
    kind: 'organization',
    organizationId,
  })
  if (!group)
    throw new OrchestrationError('not_found', 'Organization connected accounts are not configured')
  return group
}

/** The organization's connected-accounts group and its Access policy; not found when either is missing. */
export async function requireOrganizationAccountAccess(organizationId: string) {
  const group = await requireGroup(organizationId)
  const policy = await requireResourcePolicy({
    organizationId,
    resourceType: 'credential_group',
    resourceId: group.credentialGroupId,
    codec: organizationAccountAccessPolicyCodec,
  })
  return { group, policy }
}

const activeOrganizationWorkspace = (organizationId: string) =>
  and(eq(workspace.organizationId, organizationId), isNull(workspace.archivedAt))

/**
 * The granted workspaces still active in the organization, by name. A grant whose workspace was
 * archived or moved away since is left out; the next save drops it from the policy.
 */
export async function listActiveGrantedWorkspaces(
  organizationId: string,
  grantedIds: string[]
): Promise<{ id: string; name: string }[]> {
  if (!grantedIds.length) return []
  return db
    .select({ id: workspace.id, name: workspace.name })
    .from(workspace)
    .where(and(activeOrganizationWorkspace(organizationId), inArray(workspace.id, grantedIds)))
    .orderBy(asc(workspace.name), asc(workspace.id))
}

/**
 * The Access grants of active workspaces, with their names. Reads only granted workspaces, so it
 * is bounded by the grant cap however many workspaces the organization has.
 */
export const getOrganizationAccountWorkspaceAccess = defineOrganizationAccountsUseCase({
  operation: organizationAccountAccessOperations.read,
  async execute({ context }) {
    const { policy } = await requireOrganizationAccountAccess(context.organizationId)
    const workspaces = await listActiveGrantedWorkspaces(
      context.organizationId,
      listOrganizationAccountWorkspaceIds(policy.document)
    )
    const activeIds = new Set(workspaces.map((entry) => entry.id))
    return {
      revision: policy.revision,
      grants: listOrganizationAccountWorkspaceGrants(policy.document).filter((grant) =>
        activeIds.has(grant.workspaceId)
      ),
      workspaces,
      credentialTypes: getOrganizationCredentialTypeCatalog(),
    }
  },
})

/** Finds active workspaces of the organization that do not have access yet, by name. */
export const searchOrganizationAccountWorkspaces = defineOrganizationAccountsUseCase({
  operation: organizationAccountAccessOperations.read,
  async execute({
    input,
    context,
  }: {
    input: { organizationId: string; search: string }
    context: OrganizationMembershipContext
  }) {
    const { policy } = await requireOrganizationAccountAccess(context.organizationId)
    const grantedIds = listOrganizationAccountWorkspaceIds(policy.document)
    const search = input.search.trim()
    const workspaces = await db
      .select({ id: workspace.id, name: workspace.name })
      .from(workspace)
      .where(
        and(
          activeOrganizationWorkspace(context.organizationId),
          grantedIds.length ? notInArray(workspace.id, grantedIds) : undefined,
          search ? ilike(workspace.name, `%${escapeLikePattern(search)}%`) : undefined
        )
      )
      .orderBy(asc(workspace.name), asc(workspace.id))
      .limit(ORGANIZATION_ACCOUNT_WORKSPACE_SEARCH_LIMIT)
    return { workspaces }
  },
})

export const updateOrganizationAccountWorkspaceAccess = defineOrganizationAccountsUseCase({
  operation: organizationAccountAccessOperations.update,
  async execute({
    input,
    context,
  }: {
    input: { organizationId: string; revision: number; grants: OrganizationAccountWorkspaceGrant[] }
    context: OrganizationMembershipContext
  }) {
    const parsed = organizationAccountWorkspaceGrantsSchema.safeParse(input.grants)
    if (!parsed.success)
      throw new OrchestrationError(
        'validation',
        'Workspace grants must contain unique workspace IDs and valid integration selections'
      )
    const group = await requireGroup(context.organizationId)
    if (parsed.data.length) {
      const rows = await db
        .select({ id: workspace.id })
        .from(workspace)
        .where(
          and(
            activeOrganizationWorkspace(context.organizationId),
            inArray(
              workspace.id,
              parsed.data.map((grant) => grant.workspaceId)
            )
          )
        )
      if (rows.length !== parsed.data.length)
        throw new OrchestrationError(
          'validation',
          'Every allowed workspace must be active and belong to this organization'
        )
    }
    const document = buildOrganizationAccountAccessPolicy(group.credentialGroupId, parsed.data)
    /** Indented JSON conservatively includes the whitespace PostgreSQL adds to jsonb text. */
    if (
      Buffer.byteLength(JSON.stringify(document, null, 1), 'utf8') >
      ORGANIZATION_ACCOUNT_POLICY_DOCUMENT_MAX_BYTES
    ) {
      throw new OrchestrationError(
        'validation',
        'Workspace access policy is too large. Reduce the number of selected integrations or workspaces.'
      )
    }
    try {
      const policy = await writeResourcePolicy({
        organizationId: context.organizationId,
        resourceType: 'credential_group',
        resourceId: group.credentialGroupId,
        codec: organizationAccountAccessPolicyCodec,
        expectedRevision: input.revision,
        document,
        actorUserId: context.userId,
      })
      return {
        credentialGroupId: group.credentialGroupId,
        name: group.name,
        revision: policy.revision,
        grants: listOrganizationAccountWorkspaceGrants(policy.document),
      }
    } catch (error) {
      if (error instanceof ResourcePolicyRevisionConflictError)
        throw new OrchestrationError(
          'conflict',
          'Workspace access changed. Reload before saving again.'
        )
      throw error
    }
  },
  projectAudit: (result) => ({
    resourceId: result.credentialGroupId,
    resourceName: result.name,
    description: `Allowed ${result.grants.length} workspaces to use organization connected accounts`,
  }),
})
