import type { OrganizationMembershipContext } from '@/lib/core/application/organization-authorization'
import {
  configureOrganizationMcpOperation,
  evictReconfiguredMcpServers,
  requireOrganizationAccountsGroupId,
} from '@/lib/credential-groups/application/configure-organization-mcp'
import { defineOrganizationAccountsUseCase } from '@/lib/credential-groups/application/organization-accounts'
import { getOrganizationMcpSetupOperation } from '@/lib/credential-groups/application/organization-databricks-setup'
import {
  loadOrganizationHexHost,
  updateManagedMcpConnector,
} from '@/lib/credential-groups/managed-mcp-service'

export const getOrganizationHexSetup = defineOrganizationAccountsUseCase({
  operation: getOrganizationMcpSetupOperation,
  async execute({ context }) {
    const credentialGroupId = await requireOrganizationAccountsGroupId(context.organizationId)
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
    const credentialGroupId = await requireOrganizationAccountsGroupId(context.organizationId)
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
  afterSuccess: ({ result }) => evictReconfiguredMcpServers(result),
})
