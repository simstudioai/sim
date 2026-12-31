import type { Principal } from '@sim/auth/principal'
import { compareStrings } from '@sim/utils/string'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { listViewerOrganizationAccounts } from '@/lib/credential-groups/viewer-accounts'
import { listWorkspacesAllowingAccountCredentials } from '@/lib/credentials/application/workspace-account-visibility'
import { accessibleWorkspaceIdsQuery } from '@/lib/workspaces/utils'

const organizationAccountWorkspacesOperation = defineOrganizationOperation({
  id: 'credentials.organization.personal.workspaces',
  contentDelivery: 'none',
  minimumRole: 'member',
  principalKinds: ['organization_delegated'],
  delegatedServices: ['copilot'],
  delegationAudience: 'sim:knowledge',
  capability: 'copilot.use',
})

/**
 * The person's active workspaces in the organization where each of their organization accounts
 * (the same ones Search lists) may be used now, keyed by credential id. Others are not listed.
 * The result is discovery only: every use is authorized again against live policy.
 */
export const listOrganizationAccountWorkspaces = {
  operation: organizationAccountWorkspacesOperation,
  async execute({
    principal,
    input,
  }: {
    principal: Principal
    input: { organizationId: string }
  }): Promise<Map<string, string[]>> {
    const context = await authorizeOrganizationOperation(
      principal,
      organizationAccountWorkspacesOperation,
      input
    )
    const [accounts, workspaces] = await Promise.all([
      listViewerOrganizationAccounts({
        organizationId: context.organizationId,
        userId: context.userId,
      }),
      accessibleWorkspaceIdsQuery(context.userId, 'active', {
        organizationId: context.organizationId,
      }),
    ])
    /** An organization admin's explicit grants come back twice, once from each source. */
    const workspaceIds = [...new Set(workspaces.map(({ id }) => id))].sort(compareStrings)
    return listWorkspacesAllowingAccountCredentials(
      context.organizationId,
      workspaceIds,
      accounts.map((account) => ({
        id: account.credentialId,
        type: 'managed_oauth',
        providerId: account.providerId,
      }))
    )
  },
}
