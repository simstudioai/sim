import { internalRateLimits } from '@/lib/api/server/routes/internal-json-route'

export const internalAccessGrantReadLimit = internalRateLimits.user({
  bucketName: 'access-grants:read',
  config: { maxTokens: 120, refillRate: 60, refillIntervalMs: 60000 },
})

export const internalAccessGrantWriteLimit = internalRateLimits.user({
  bucketName: 'access-grants:write',
  config: { maxTokens: 30, refillRate: 10, refillIntervalMs: 60000 },
})
