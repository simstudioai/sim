import type { OrganizationMembershipContext } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { defineOrganizationAccountsUseCase } from '@/lib/credential-groups/application/organization-accounts'
import { loadScopedAccountsCredentialListContext } from '@/lib/credential-groups/credentials'
import { updateManagedMcpConnector } from '@/lib/credential-groups/managed-mcp-service'
import { clearCredentialGroupMcpOAuthAttempts } from '@/lib/credential-groups/mcp-oauth-state'
import { evictMcpServerConnections } from '@/lib/mcp/connection-pool'

export const configureOrganizationMcpOperation = defineOrganizationOperation({
  id: 'organization_accounts.mcp.configure',
  minimumRole: 'admin',
  principalKinds: ['session'],
  capability: 'integrations.manage',
})

export interface ConfigureOrganizationMcpInput {
  organizationId: string
  url: string
  oauthClientId: string
  oauthClientSecret?: string | null
  name?: string
}

/** The organization's connected accounts group, which owns its managed MCP providers. */
export async function requireOrganizationAccountsGroupId(organizationId: string): Promise<string> {
  const group = await loadScopedAccountsCredentialListContext({
    kind: 'organization',
    organizationId,
  })
  if (!group)
    throw new OrchestrationError('not_found', 'Organization connected accounts are not configured')
  return group.credentialGroupId
}

/** Drops pending sign-ins and pooled connections that a provider reconfiguration invalidated. */
export async function evictReconfiguredMcpServers(result: {
  resetMcpServerIds: string[]
  retiredMcpConnectionIds: string[]
}): Promise<void> {
  await clearCredentialGroupMcpOAuthAttempts(result.resetMcpServerIds)
  await Promise.all(
    [...result.resetMcpServerIds, ...result.retiredMcpConnectionIds].map((id) =>
      evictMcpServerConnections(id, 'organization MCP configuration changed')
    )
  )
}

export const configureOrganizationMcp = defineOrganizationAccountsUseCase({
  operation: configureOrganizationMcpOperation,
  async execute({
    input,
    context,
  }: {
    input: ConfigureOrganizationMcpInput
    context: OrganizationMembershipContext
  }) {
    const credentialGroupId = await requireOrganizationAccountsGroupId(context.organizationId)
    const result = await updateManagedMcpConnector({
      organizationId: context.organizationId,
      credentialGroupId,
      connectorId: 'databricks',
      input: {
        url: input.url,
        oauthClientId: input.oauthClientId,
        oauthClientSecret: input.oauthClientSecret,
        name: input.name,
      },
    })
    return { ...result, credentialGroupId }
  },
  projectAudit: ({ credentialGroupId }) => ({
    resourceId: credentialGroupId,
    resourceName: 'Connected accounts',
    description: 'Configured the organization Databricks provider',
  }),
  afterSuccess: ({ result }) => evictReconfiguredMcpServers(result),
})
