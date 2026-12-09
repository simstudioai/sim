import {
  getOrganizationConnectionRequestPolicyContract,
  updateOrganizationConnectionRequestPolicyContract,
} from '@/lib/api/contracts/organization-accounts'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  getOrganizationConnectionRequestPolicy,
  organizationConnectionRequestOperations,
  updateOrganizationConnectionRequestPolicy,
} from '@/lib/credential-groups/application/organization-connection-requests'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationConnectionRequestPolicyContract,
  auth: internalSessionAuth,
  operation: organizationConnectionRequestOperations.read,
  rateLimit: internalRateLimits.none({
    reason: 'Bounded administrator connection request settings read',
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: getOrganizationConnectionRequestPolicy,
})

export const PUT = defineInternalJsonRoute({
  contract: updateOrganizationConnectionRequestPolicyContract,
  auth: internalSessionAuth,
  operation: organizationConnectionRequestOperations.update,
  rateLimit: internalRateLimits.none({
    reason: 'Administrator policy revision protects bounded connection request updates',
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
  useCase: updateOrganizationConnectionRequestPolicy,
  present: ({ revision, policy }) => ({ revision, policy }),
})
