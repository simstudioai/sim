import { startOrganizationAccountConnectionContract } from '@/lib/api/contracts/organization-accounts'
import { createCredentialGroupInternalErrorPolicy } from '@/lib/api/server/credential-group-routes'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  organizationAccountOperations,
  startOrganizationAccountConnection,
} from '@/lib/credential-groups/application/organization-accounts'

export const POST = defineInternalJsonRoute({
  contract: startOrganizationAccountConnectionContract,
  auth: internalSessionAuth,
  operation: organizationAccountOperations.connect,
  rateLimit: internalRateLimits.none({
    reason: 'Bounded current-member self-enrollment; no email delivery',
  }),
  errorPolicy: createCredentialGroupInternalErrorPolicy('Failed to connect account'),
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    ...body,
    ...(body.oauthCompletionId ? { origin: 'integrations' as const } : {}),
  }),
  useCase: startOrganizationAccountConnection,
})
