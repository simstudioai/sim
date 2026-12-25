import { getOrganizationHomeEmailContract } from '@/lib/api/contracts/organization-home'
import { createCredentialGroupInternalErrorPolicy } from '@/lib/api/server/credential-group-routes'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  organizationHomeOperations,
  readOrganizationHomeEmail,
} from '@/lib/organizations/application/home-widgets'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationHomeEmailContract,
  auth: internalSessionAuth,
  operation: organizationHomeOperations.readEmail,
  rateLimit: internalRateLimits.user({
    bucketName: 'organization-home-email',
    config: { maxTokens: 20, refillRate: 20, refillIntervalMs: 60_000 },
  }),
  errorPolicy: createCredentialGroupInternalErrorPolicy(
    'Failed to load email',
    'Organization not found'
  ),
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: readOrganizationHomeEmail,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
