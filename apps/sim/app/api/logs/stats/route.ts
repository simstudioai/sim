import { getDashboardStatsContract } from '@/lib/api/contracts/logs'
import {
  defineInternalJsonRoute,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { getDashboardLogStats } from '@/lib/logs/application/get-log-stats'
import { logOperations } from '@/lib/logs/application/operations'

export const revalidate = 0

/** GET /api/logs/stats - The logs dashboard's bucketed run counts, errors and latency. */
export const GET = defineInternalJsonRoute({
  contract: getDashboardStatsContract,
  auth: internalSessionAuth,
  operation: logOperations.readStats,
  rateLimit: internalRateLimits.none({ reason: 'Preserve existing internal logs stats behavior' }),
  errorPolicy: {
    ...internalOrchestrationErrorPolicy,
    unhandled: () => internalErrorResponse(500, { error: 'Failed to load log stats' }),
  },
  mapInput: ({ query }) => query,
  useCase: getDashboardLogStats,
  present: (stats) => stats,
})
