import { purgeLogsContract } from '@/lib/api/contracts/logs'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { logOperations } from '@/lib/logs/application/operations'
import { purgeRunLogs } from '@/lib/logs/application/purge-runs'

/** POST /api/logs/purge - Permanently deletes the logs of the runs chosen on the Logs page. */
export const POST = defineInternalJsonRoute({
  contract: purgeLogsContract,
  auth: internalSessionAuth,
  operation: logOperations.purge,
  rateLimit: internalRateLimits.user({ bucketName: 'logs-purge' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: purgeRunLogs,
  present: (results) => ({ results }),
})
