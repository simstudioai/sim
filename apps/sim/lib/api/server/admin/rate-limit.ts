import { internalRateLimits } from '@/lib/api/server/routes/internal-json-route'

/** Separate machine identities share neither a person nor another credential's rate bucket. */
export const adminApiRateLimit = internalRateLimits.principal({
  bucketName: 'admin-service-api',
  subject(principal) {
    if (principal.kind !== 'admin') throw new Error('Admin rate policy requires Admin authority')
    return principal.credential.kind === 'service'
      ? principal.credential.credentialId
      : 'environment'
  },
  config: { maxTokens: 120, refillRate: 120, refillIntervalMs: 60_000 },
})
