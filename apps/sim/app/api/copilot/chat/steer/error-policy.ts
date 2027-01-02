import {
  extendInternalErrorPolicy,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
} from '@/lib/api/server/routes'
import { SteeringRefusedError } from '@/lib/mothership/request/application/controls'

/** The steer routes' error envelope: a refused steer answers `{ error, code }` with its status. */
export const steeringErrorPolicy = extendInternalErrorPolicy(
  internalOrchestrationErrorPolicy,
  (error) =>
    error instanceof SteeringRefusedError
      ? internalErrorResponse(error.status, { error: error.message, code: error.code })
      : null
)
