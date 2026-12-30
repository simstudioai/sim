import { markFailureKind } from '@/lib/core/errors/failure-log'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { CredentialGroupApplicationContext } from '@/lib/credential-groups/application/authorization'
import { resolveCredentialGroupWorkspaceContext } from '@/lib/credential-groups/application/context'
import type { OrganizationAccountAccessPolicy } from '@/lib/credential-groups/application/workspace-access-policy'
import {
  organizationAccountAccessPolicyCodec,
  organizationAccountPolicyAllowsWorkspace,
} from '@/lib/credential-groups/application/workspace-access-policy'
import {
  getOrganizationCredentialTypeCatalog,
  type OrganizationCredentialType,
} from '@/lib/credential-groups/credential-types'
import { loadScopedAccountsCredentialListContext } from '@/lib/credential-groups/credentials'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { requireResourcePolicy } from '@/lib/resource-policies/repository'

export interface OrganizationAccountsWorkspaceContext extends CredentialGroupApplicationContext {
  organizationId: string
  /** The group's public identity, for secret-free connect links. */
  publicId: string
  workspaceAccessPolicy?: OrganizationAccountAccessPolicy
}

/**
 * An organization admin's access policy keeps this workspace from the organization's connected
 * accounts: their decision, which only they can change, so it is attributed to the user wherever
 * it surfaces.
 */
export class OrganizationAccountsWorkspaceDeniedError extends OrchestrationError {
  constructor(message: string) {
    super('forbidden', message)
    markFailureKind(this, 'user')
  }
}

/** Resolves the singleton using the executing workspace's current organization. */
export async function resolveOrganizationAccountsWorkspaceContext(
  workspaceId: string
): Promise<OrganizationAccountsWorkspaceContext> {
  const workspace = await resolveCredentialGroupWorkspaceContext(workspaceId)
  if (!workspace.workspaceOrganizationId) {
    throw new OrchestrationError('forbidden', 'This workspace does not belong to an organization')
  }
  const group = await loadScopedAccountsCredentialListContext({
    kind: 'organization',
    organizationId: workspace.workspaceOrganizationId,
  })
  if (!group)
    throw new OrchestrationError('not_found', 'Organization connected accounts are not configured')
  return { ...group, ...workspace, organizationId: workspace.workspaceOrganizationId }
}

/** Uses live policy and ownership; cached selections and deployment snapshots never grant access. */
export async function requireOrganizationAccountsWorkspaceAccess(
  context: {
    workspaceId: string
    workspaceOrganizationId: string | null
    organizationId: string
    credentialGroupId: string
  },
  credentialType?: OrganizationCredentialType
): Promise<OrganizationAccountAccessPolicy> {
  if (context.organizationId !== context.workspaceOrganizationId) {
    throw new OrchestrationError(
      'forbidden',
      'This credential group belongs to another organization'
    )
  }
  if (
    !(await isScopedCredentialGroupsAvailable({
      kind: 'organization',
      organizationId: context.organizationId,
    }))
  ) {
    throw new OrchestrationError('not_found', 'Organization connected accounts are not available')
  }
  const policy = await requireResourcePolicy({
    organizationId: context.organizationId,
    resourceType: 'credential_group',
    resourceId: context.credentialGroupId,
    codec: organizationAccountAccessPolicyCodec,
  })
  if (
    !organizationAccountPolicyAllowsWorkspace(policy.document, context.workspaceId, credentialType)
  ) {
    const provider = getOrganizationCredentialTypeCatalog().find(
      (entry) => entry.id === credentialType
    )?.label
    throw new OrganizationAccountsWorkspaceDeniedError(
      `This workspace can't use the organization's ${provider ? `${provider} accounts` : 'connected accounts'}. An organization admin can allow it in organization settings under Connected account groups → Access.`
    )
  }
  return policy.document
}
