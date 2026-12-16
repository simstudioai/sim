import {
  configureOrganizationHexContract,
  getOrganizationHexSetupContract,
} from '@/lib/api/contracts/organization-accounts'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { configureOrganizationMcpOperation } from '@/lib/credential-groups/application/configure-organization-mcp'
import { getOrganizationDatabricksSetupOperation } from '@/lib/credential-groups/application/organization-databricks-setup'
import {
  configureOrganizationHex,
  getOrganizationHexSetup,
} from '@/lib/credential-groups/application/organization-hex-setup'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationHexSetupContract,
  auth: internalSessionAuth,
  operation: getOrganizationDatabricksSetupOperation,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-hex-setup' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: getOrganizationHexSetup,
  present: ({ host }) => ({ host }),
})

export const PUT = defineInternalJsonRoute({
  contract: configureOrganizationHexContract,
  auth: internalSessionAuth,
  operation: configureOrganizationMcpOperation,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-hex-setup' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
  useCase: configureOrganizationHex,
  present: ({ mcpServer }) => ({ mcpServer }),
})
