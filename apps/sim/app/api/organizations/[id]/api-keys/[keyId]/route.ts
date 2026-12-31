import { organizationApiKeyOperations } from '@/lib/api-key/application/operations'
import { revokeOrganizationApiKey } from '@/lib/api-key/application/organization-api-keys'
import { deleteOrganizationApiKeyContract } from '@/lib/api/contracts/api-keys'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export const DELETE = defineInternalJsonRoute({
  contract: deleteOrganizationApiKeyContract,
  auth: internalSessionAuth,
  operation: organizationApiKeyOperations.revoke,
  rateLimit: internalRateLimits.none({ reason: 'Session-only revocation by administrators.' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, keyId: params.keyId }),
  useCase: revokeOrganizationApiKey,
  present: () => ({ success: true as const }),
})
