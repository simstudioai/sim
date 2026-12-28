import { inspectCustomSourceContract } from '@/lib/api/contracts/custom-search-sources'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { getMcpOauthRedirectUrl } from '@/lib/mcp/oauth/redirect-url'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import { inspectOrganizationCustomSource } from '@/ee/sim-search/application/custom-sources'

export const POST = defineInternalJsonRoute({
  contract: inspectCustomSourceContract,
  auth: internalSessionAuth,
  operation: customSourceOperations.inspect,
  rateLimit: internalRateLimits.user({ bucketName: 'custom-search-sources' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
  useCase: inspectOrganizationCustomSource,
  present: (inspection) => ({ ...inspection, redirectUrl: getMcpOauthRedirectUrl() }),
})
