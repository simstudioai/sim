import { NextResponse } from 'next/server'
import type { z } from 'zod'
import { getValidationErrorMessage } from '@/lib/api/server'
import { adminErrorPolicy } from '@/lib/api/server/admin'
import { type InternalErrorPolicy, internalErrorResponse } from '@/lib/api/server/routes'
import { asOrchestrationError, statusForOrchestrationError } from '@/lib/core/orchestration/types'

function outboxFailureBody(message: string) {
  return { success: false, error: message }
}

/**
 * The outbox endpoints answer their own refusals and failures as `{ success: false, error }`.
 * Authentication, rate limiting and the Admin access check keep the Admin envelope.
 */
export function outboxErrorPolicy(failureMessage: string): InternalErrorPolicy {
  const admin = adminErrorPolicy(failureMessage)
  return {
    project(error) {
      const classified = asOrchestrationError(error)
      if (classified?.code === 'validation' || classified?.code === 'not_found') {
        return internalErrorResponse(
          statusForOrchestrationError(classified.code),
          outboxFailureBody(classified.message)
        )
      }
      return admin.project(error)
    },
    unhandled: () => internalErrorResponse(500, outboxFailureBody(failureMessage)),
    outage: admin.outage,
  }
}

/** Parse failures in the outbox endpoints' `{ success: false, error }` shape. */
export function outboxParseOptions(validationFallback: string) {
  return {
    validationErrorResponse: (error: z.ZodError) =>
      NextResponse.json(outboxFailureBody(getValidationErrorMessage(error, validationFallback)), {
        status: 400,
      }),
    invalidJsonResponse: () =>
      NextResponse.json(outboxFailureBody('Request body must be valid JSON'), { status: 400 }),
  }
}
