import { internalRateLimits } from '@/lib/api/server/routes/internal-json-route'

/**
 * One budget per Admin identity across the whole Admin API: each service credential has its own,
 * as does each admin the dashboard asserts on the deployment key. Deployment-key requests that
 * assert no admin (operator scripts) share one. The asserted admin is attribution, not proof, so
 * this paces the dashboard's people apart rather than containing the deployment key's holder.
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
