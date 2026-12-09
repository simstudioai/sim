import {
  getOrganizationTwoFactorPolicyContract,
  updateOrganizationTwoFactorPolicyContract,
} from '@/lib/api/contracts/organization'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  readOrganizationTwoFactorPolicy,
  setOrganizationTwoFactorPolicy,
} from '@/lib/organizations/application/two-factor-policy'

/** Whether members must use two-factor authentication, and how many have not set it up. */
export const GET = defineInternalJsonRoute({
  contract: getOrganizationTwoFactorPolicyContract,
  auth: internalSessionAuth,
  operation: readOrganizationTwoFactorPolicy.operation,
  rateLimit: internalRateLimits.none({ reason: 'Settings read behind organization membership' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: readOrganizationTwoFactorPolicy,
  present: (policy) => ({ success: true as const, data: policy }),
})

/** Turns the requirement on or off. Turning it on signs out members who have not enrolled. */
export const PUT = defineInternalJsonRoute({
  contract: updateOrganizationTwoFactorPolicyContract,
  auth: internalSessionAuth,
  operation: setOrganizationTwoFactorPolicy.operation,
  rateLimit: internalRateLimits.user({ bucketName: 'two-factor-set-requirement' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    requireTwoFactor: body.requireTwoFactor,
  }),
  useCase: setOrganizationTwoFactorPolicy,
  present: ({ organizationName: _name, revokedSessions: _revoked, ...policy }) => ({
    success: true as const,
    data: policy,
  }),
})
