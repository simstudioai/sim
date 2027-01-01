import type { NextRequest } from 'next/server'
import { copilotChatSteerDispositionContract } from '@/lib/api/contracts/copilot'
import {
  defineInternalJsonRoute,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import {
  readSteerDisposition,
  runControlOperations,
  SteeringRefusedError,
} from '@/lib/mothership/request/application/controls'
import { withIncomingWorkerSpan } from '@/lib/mothership/request/otel'

const handler = defineInternalJsonRoute({
  contract: copilotChatSteerDispositionContract,
  auth: internalSessionAuth,
  operation: runControlOperations.steer,
  rateLimit: internalRateLimits.none({
    reason:
      "Authenticated lifecycle control; a Send now must learn its steer's fate while and after the run is active.",
  }),
  errorPolicy: {
    project: (error) =>
      error instanceof SteeringRefusedError
        ? internalErrorResponse(error.status, { error: error.message, code: error.code })
        : internalOrchestrationErrorPolicy.project(error),
  },
  mapInput: ({ body }) => body,
  useCase: readSteerDisposition,
})

export const POST = (request: NextRequest, context?: Parameters<typeof handler>[1]) =>
  withIncomingWorkerSpan(request.headers, TraceSpan.CopilotChatSteerStream, undefined, () =>
    handler(request, context)
  )
