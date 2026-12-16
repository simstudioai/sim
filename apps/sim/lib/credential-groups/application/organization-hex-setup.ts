import type { OrganizationMembershipContext } from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { configureOrganizationMcpOperation } from '@/lib/credential-groups/application/configure-organization-mcp'
import { defineOrganizationAccountsUseCase } from '@/lib/credential-groups/application/organization-accounts'
import { getOrganizationDatabricksSetupOperation } from '@/lib/credential-groups/application/organization-databricks-setup'
import { loadScopedAccountsCredentialListContext } from '@/lib/credential-groups/credentials'
import {
  loadOrganizationHexHost,
  updateManagedMcpConnector,
} from '@/lib/credential-groups/managed-mcp-service'
import { clearCredentialGroupMcpOAuthAttempts } from '@/lib/credential-groups/mcp-oauth-state'
import { evictMcpServerConnections } from '@/lib/mcp/connection-pool'

async function requireOrganizationAccountsGroup(organizationId: string): Promise<string> {
  const group = await loadScopedAccountsCredentialListContext({
    kind: 'organization',
    organizationId,
  })
  if (!group)
    throw new OrchestrationError('not_found', 'Organization connected accounts are not configured')
  return group.credentialGroupId
}

export const getOrganizationHexSetup = defineOrganizationAccountsUseCase({
  operation: getOrganizationDatabricksSetupOperation,
  async execute({ context }) {
    const credentialGroupId = await requireOrganizationAccountsGroup(context.organizationId)
    return { host: await loadOrganizationHexHost(context.organizationId, credentialGroupId) }
  },
})

export interface ConfigureOrganizationHexInput {
  organizationId: string
  host: string
}

/** Moves the Hex provider to another workspace host; members reconnect on the new host. */
export const configureOrganizationHex = defineOrganizationAccountsUseCase({
  operation: configureOrganizationMcpOperation,
  async execute({
    input,
    context,
  }: {
    input: ConfigureOrganizationHexInput
    context: OrganizationMembershipContext
  }) {
    const credentialGroupId = await requireOrganizationAccountsGroup(context.organizationId)
    const result = await updateManagedMcpConnector({
      organizationId: context.organizationId,
      credentialGroupId,
      connectorId: 'hex',
      input: { url: input.host },
    })
    return { ...result, credentialGroupId }
  },
  projectAudit: ({ credentialGroupId }) => ({
    resourceId: credentialGroupId,
    resourceName: 'Connected accounts',
    description: 'Configured the organization Hex workspace host',
  }),
  async afterSuccess({ result }) {
    await clearCredentialGroupMcpOAuthAttempts(result.resetMcpServerIds)
    await Promise.all(
      [...result.resetMcpServerIds, ...result.retiredMcpConnectionIds].map((id) =>
        evictMcpServerConnections(id, 'organization MCP configuration changed')
      )
    )
  },
})
