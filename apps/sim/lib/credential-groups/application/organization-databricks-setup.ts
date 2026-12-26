import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { requireOrganizationAccountsGroupId } from '@/lib/credential-groups/application/configure-organization-mcp'
import { defineOrganizationAccountsUseCase } from '@/lib/credential-groups/application/organization-accounts'
import { loadOrganizationDatabricksSetup } from '@/lib/credential-groups/managed-mcp-service'

export const getOrganizationMcpSetupOperation = defineOrganizationOperation({
  id: 'organization_accounts.mcp.setup.read',
  pageRead: true,
  minimumRole: 'admin',
  principalKinds: ['session'],
  capability: 'integrations.manage',
})

export const getOrganizationDatabricksSetup = defineOrganizationAccountsUseCase({
  operation: getOrganizationMcpSetupOperation,
  async execute({ context }) {
    const server = await loadOrganizationDatabricksSetup(
      context.organizationId,
      await requireOrganizationAccountsGroupId(context.organizationId)
    )
    return { server }
  },
})
