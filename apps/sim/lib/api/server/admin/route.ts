import type { AdminPrincipal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { NextResponse } from 'next/server'
import { ZodError, type z } from 'zod'
import { AdminOperationFailedError } from '@/lib/admin/operation'
import { AdminApiNotConfiguredError } from '@/lib/api/server/admin/auth'
import { adminDashboardAuth } from '@/lib/api/server/admin/dashboard-auth'
import { adminApiRateLimit } from '@/lib/api/server/admin/rate-limit'
import {
  type InternalAuthPolicy,
  type InternalErrorPolicy,
  type InternalRefusalResponses,
  InternalUnauthenticatedError,
  internalErrorResponse,
} from '@/lib/api/server/routes/internal-json-route'
import type { JsonErrorResponseDescriptor } from '@/lib/api/server/routes/types'
import { getValidationErrorMessage, serializeZodIssues } from '@/lib/api/server/validation'
import {
  asOrchestrationError,
  messageForOrchestrationError,
  statusForOrchestrationError,
} from '@/lib/core/orchestration/types'

const logger = createLogger('AdminRoute')

function adminErrorBody(code: string, message: string, details?: unknown) {
  return { error: details === undefined ? { code, message } : { code, message, details } }
}

/** An Admin API error, for an error policy or a refusal of a route built with the shared builders. */
export function adminErrorEnvelope(
  status: number,
  code: string,
  message: string,
  details?: unknown
): JsonErrorResponseDescriptor {
  return internalErrorResponse(status, adminErrorBody(code, message, details))
}

function adminErrorResponse(status: number, code: string, message: string, details?: unknown) {
  return NextResponse.json(adminErrorBody(code, message, details), { status })
}

/**
 * A classified orchestration failure keeps its status, under its code, in the Admin envelope. A
 * `validation` failure keeps the Admin API's `BAD_REQUEST` code.
 */
function projectClassified(error: unknown): JsonErrorResponseDescriptor | null {
  const classified = asOrchestrationError(error)
  if (!classified) return null
  return adminErrorEnvelope(
    statusForOrchestrationError(classified.code),
    classified.code === 'validation' ? 'BAD_REQUEST' : classified.code.toUpperCase(),
    messageForOrchestrationError(
      { error: classified.message, errorCode: classified.code },
      'Internal server error'
    )
  )
}

/**
 * The builder checks a result against the contract after the use case ran, so a mismatch is the
 * server's fault, not the caller's: it stays a static 500 even under a policy that echoes errors.
 */
function isResponseDrift(error: unknown): boolean {
  return error instanceof ZodError
}

const ADMIN_CLIENT_ERROR_CODES: Readonly<Record<number, string>> = {
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMITED',
}

/**
 * A failure that carries its own status outside the orchestration taxonomy (an `HttpError`, or a
 * transient database failure on a read answered 503), in the Admin envelope.
 */
function adminTypedError(error: Error, status: number): JsonErrorResponseDescriptor {
  const code =
    status === 503
      ? 'UNAVAILABLE'
      : status >= 500
        ? 'INTERNAL_ERROR'
        : ADMIN_CLIENT_ERROR_CODES[status]
  return adminErrorEnvelope(status, code ?? 'BAD_REQUEST', error.message)
}

/**
 * Classified orchestration failures keep their status under their code, and an
 * {@link AdminOperationFailedError} is a 500 with its own message. Anything else is logged and
 * answers a 500 with `failureMessage`, or with the error's own message under
 * `exposeUnclassified`, for the routes whose callers have always read it.
 */
export function adminErrorPolicy(
  failureMessage = 'Internal server error',
  { exposeUnclassified = false }: { exposeUnclassified?: boolean } = {}
): InternalErrorPolicy {
  return {
    project(error) {
      const classified = projectClassified(error)
      if (classified) return classified
      if (error instanceof AdminOperationFailedError) {
        return adminErrorEnvelope(500, 'INTERNAL_ERROR', getErrorMessage(error, failureMessage))
      }
      logger.error('Admin route failed', { error, failureMessage })
      if (exposeUnclassified && !isResponseDrift(error)) {
        return adminErrorEnvelope(500, 'INTERNAL_ERROR', getErrorMessage(error, failureMessage))
      }
      return null
    },
    unhandled: () => adminErrorEnvelope(500, 'INTERNAL_ERROR', failureMessage),
    outage: projectClassified,
    typed: adminTypedError,
  }
}

/**
 * {@link adminErrorPolicy} for a binary route. The binary builder answers a failure its policy
 * does not project with a bare `{ error }` 500, so this one projects every failure.
 */
export function adminBinaryErrorPolicy(failureMessage: string): InternalErrorPolicy {
  const base = adminErrorPolicy(failureMessage)
  return {
    ...base,
    project: (error) =>
      base.project(error) ?? adminErrorEnvelope(500, 'INTERNAL_ERROR', failureMessage),
  }
}

export const adminOrchestrationErrorPolicy = adminErrorPolicy()

/**
 * The dashboard's policy: a classified failure keeps its status, and any other failure is a 400
 * carrying the error's own message, which the Admin dashboard shows its operator.
 */
export function adminDashboardErrorPolicy(failureMessage: string): InternalErrorPolicy {
  return {
    project: (error) =>
      projectClassified(error) ??
      (isResponseDrift(error)
        ? null
        : adminErrorEnvelope(400, 'BAD_REQUEST', getErrorMessage(error, failureMessage))),
    unhandled: () => adminErrorEnvelope(500, 'INTERNAL_ERROR', 'Internal server error'),
    outage: projectClassified,
    typed: adminTypedError,
  }
}

/** A read-only credential on a method that can change state, refused before anything else. */
class AdminWriteAccessRequiredError extends InternalUnauthenticatedError {
  constructor() {
    super('Full Admin access required')
    this.name = 'AdminWriteAccessRequiredError'
  }
}

const READ_METHODS = new Set(['GET', 'HEAD'])

/**
 * {@link adminDashboardAuth}, refusing a read-only credential on every method but GET and HEAD.
 * Each use case checks its operation's declared access too (a GET that returns secrets needs
 * `write`); this floor keeps a write route whose operation forgot to declare it from admitting one.
 */
const adminRouteAuth: InternalAuthPolicy<AdminPrincipal> = {
  async authenticate(request) {
    const principal = await adminDashboardAuth.authenticate(request)
    if (principal.access !== 'write' && !READ_METHODS.has(request.method)) {
      throw new AdminWriteAccessRequiredError()
    }
    // Audit records name the shared Admin API actor, so this is where a service credential's
    // requests stay attributable. Never log the presented key.
    if (principal.credential.kind === 'service') {
      logger.info('Admin service credential request', {
        credentialId: principal.credential.credentialId,
        method: request.method,
        path: request.nextUrl.pathname,
      })
    }
    return principal
  },
}

const adminRefusals: InternalRefusalResponses = {
  unauthenticated(error) {
    if (error instanceof AdminWriteAccessRequiredError) {
      return adminErrorEnvelope(403, 'FORBIDDEN', error.message)
    }
    if (error instanceof AdminApiNotConfiguredError) {
      return adminErrorEnvelope(
        503,
        'NOT_CONFIGURED',
        'Admin API is not configured. Set ADMIN_API_KEY environment variable.'
      )
    }
    return adminErrorEnvelope(401, 'UNAUTHORIZED', error.message)
  },
  rateLimited(limited) {
    const response = adminErrorResponse(429, 'RATE_LIMITED', 'Rate limit exceeded')
    for (const header of ['retry-after', 'x-ratelimit-reset']) {
      const value = limited.headers.get(header)
      if (value) response.headers.set(header, value)
    }
    return response
  },
}

/** A 400 naming the request's invalid fields, in the Admin envelope. */
function adminValidationErrorResponse(error: z.ZodError): NextResponse {
  return adminErrorResponse(
    400,
    'BAD_REQUEST',
    getValidationErrorMessage(error, 'Invalid request body'),
    serializeZodIssues(error)
  )
}

function adminInvalidJsonResponse(): NextResponse {
  return adminErrorResponse(400, 'BAD_REQUEST', 'Request body must be valid JSON')
}

/**
 * The options every Admin API route shares, spread into a shared route builder: Admin
 * authentication (with the dashboard's asserted human), the per-credential budget, and the Admin
 * error envelope on every refusal. A route overrides `errorPolicy` to keep its own failure message.
 */
export const adminRoute = {
  auth: adminRouteAuth,
  rateLimit: adminApiRateLimit,
  refusals: adminRefusals,
  errorPolicy: adminOrchestrationErrorPolicy,
  parseOptions: {
    validationErrorResponse: adminValidationErrorResponse,
    invalidJsonResponse: adminInvalidJsonResponse,
  },
} as const
