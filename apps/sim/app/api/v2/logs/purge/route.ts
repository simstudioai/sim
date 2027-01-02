import { v2PurgeLogsContract } from '@/lib/api/contracts/v2/logs'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2LogErrorPolicies } from '@/lib/logs/api/route-policies'
import { logOperations } from '@/lib/logs/application/operations'
import { purgeRunLogs } from '@/lib/logs/application/purge-runs'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/** Permanently deletes the logs of chosen runs, and answers for each run on its own. */
export const POST = defineV2JsonRoute({
  contract: v2PurgeLogsContract,
  operation: logOperations.purge,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2LogErrorPolicies.default,
  mapInput: ({ body }) => body,
  useCase: purgeRunLogs,
  present: (results) => ({ data: { results } }),
})
