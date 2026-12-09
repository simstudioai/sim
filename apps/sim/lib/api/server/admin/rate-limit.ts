import { internalRateLimits } from '@/lib/api/server/routes/internal-json-route'

/**
 * One budget per Admin identity across the Admin API: each service credential, each admin the
 * dashboard asserts on the deployment key, and one shared by deployment-key requests without one.
 */
export const adminApiRateLimit = internalRateLimits.principal({
  bucketName: 'admin-service-api',
  subject(principal) {
    if (principal.kind !== 'admin') throw new Error('Admin rate policy requires Admin authority')
    const { credential } = principal
    if (credential.kind === 'service') return credential.credentialId
    return credential.humanEmail ? `environment:${credential.humanEmail}` : 'environment'
  },
  config: { maxTokens: 120, refillRate: 120, refillIntervalMs: 60_000 },
})
