import { organizationApiKeyOperations } from '@/lib/api-key/application/operations'
import {
  createOrganizationApiKey,
  listOrganizationApiKeys,
} from '@/lib/api-key/application/organization-api-keys'
import {
  createOrganizationApiKeyContract,
  listOrganizationApiKeysContract,
} from '@/lib/api/contracts/api-keys'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export const GET = defineInternalJsonRoute({
  contract: listOrganizationApiKeysContract,
  auth: internalSessionAuth,
  operation: organizationApiKeyOperations.list,
  rateLimit: internalRateLimits.none({ reason: 'Session-only settings read for administrators.' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: listOrganizationApiKeys,
  present: (keys) => ({ keys }),
})

export const POST = defineInternalJsonRoute({
  contract: createOrganizationApiKeyContract,
  auth: internalSessionAuth,
  operation: organizationApiKeyOperations.create,
  rateLimit: internalRateLimits.user({
    bucketName: 'organization-api-key-create',
    config: { maxTokens: 10, refillRate: 5, refillIntervalMs: 60_000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
  useCase: createOrganizationApiKey,
  present: (key) => ({ key }),
})
