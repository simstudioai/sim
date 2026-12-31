import { createLogger, runWithRequestContext } from '@sim/logger'
import { resolveClientInfo } from '@sim/utils/client-info'
import {
  describeError,
  findCause,
  getErrorMessage,
  getTransientDatabaseFailure,
  redactBoundParameters,
} from '@sim/utils/errors'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { hasExternalApiCredentials } from '@/lib/api/server/credential-headers'
import { getRateLimitHeaders } from '@/lib/api/server/rate-limit-context'
import { ADMISSION_RETRY_AFTER_SECONDS } from '@/lib/core/admission/transient-failure'
import { getMainCSPPolicy } from '@/lib/core/security/csp'
import { HttpError } from '@/lib/core/utils/http-error'
import { maskPathCredential } from '@/lib/core/utils/logging'
import { generateRequestId } from '@/lib/core/utils/request'
import { readResponseError } from '@/lib/core/utils/response-error'
import { MAX_CALL_CHAIN_DEPTH, parseCallChain, SIM_VIA_HEADER } from '@/lib/execution/call-chain'
import { trackInFlightRequest } from '@/lib/monitoring/in-flight-requests'
import { withPermissionGroupScope } from '@/lib/permission-groups/request-scope.server'

/** For API responses that set no policy of their own; `next.config.ts` covers every other path. */
const API_CONTENT_SECURITY_POLICY = getMainCSPPolicy()

const logger = createLogger('RouteHandler')

type RouteHandler<T = unknown> = (
  request: NextRequest,
  context: T
) => Promise<NextResponse | Response> | NextResponse | Response

interface RouteHandlerErrorContext {
  error: unknown
  requestId: string
}

interface RouteHandlerTypedErrorContext {
  error: HttpError
  requestId: string
  status: number
}

interface RouteHandlerOptions {
  /**
   * 5xx statuses the route returns on purpose as a degraded answer (with its own throttled
   * logging), so each one is logged at info rather than as a server error.
   */
  degradedStatuses?: readonly number[]
  /**
   * 4xx statuses that are the route's ordinary answer (a missing page served on purpose), so each
   * one is logged at info rather than as a client error.
   */
  expectedStatuses?: readonly number[]
  /**
   * Masks a credential in the URL before the path reaches logs, analytics, and monitoring, where
   * the built-in `maskPathCredential` does not cover the route.
   */
  maskLoggedPath?: (pathname: string) => string
  clientAbortResponse?: (context: RouteHandlerErrorContext) => NextResponse | Response
  typedErrorResponse?: (context: RouteHandlerTypedErrorContext) => NextResponse | Response
  unhandledErrorResponse?: (context: RouteHandlerErrorContext) => NextResponse | Response
}

/**
 * Reads a numeric `statusCode` (4xx or 5xx) off an `HttpError` so typed domain
 * errors (e.g. `WorkspaceAccessDeniedError`, `InvalidFieldError`) map to the
 * correct HTTP status when they bubble up unhandled instead of defaulting to
 * 500.
 *
 * Uses an `instanceof HttpError` check (not duck-typing on `statusCode`) so
 * third-party errors that happen to carry a `statusCode`-shaped field cannot
 * trigger this path and leak their internal `message` to the client.
 *
 * When a typed status is returned, the error's `message` is sent to the client
 * verbatim — matching the NestJS `HttpException` / Spring `ResponseStatusException`
 * convention. Subclasses of `HttpError` are responsible for keeping `message`
 * safe to expose to clients (no stack traces, secrets, file paths, ORM
 * internals).
 */
function readTypedError(error: unknown): RouteHandlerTypedErrorContext['error'] | undefined {
  if (!(error instanceof HttpError)) return undefined
  const status = error.statusCode
  if (!Number.isInteger(status) || status < 400 || status >= 600) return undefined
  return error
}

class DatabaseTemporarilyUnavailableError extends HttpError {
  readonly statusCode = 503

  constructor() {
    super('Service temporarily unavailable. Please try again.')
    this.name = 'DatabaseTemporarilyUnavailableError'
  }
}

/** Methods with no side effects (RFC 9110 §9.2.1), so a failed attempt left nothing behind. */
const SAFE_METHODS = new Set(['GET', 'HEAD'])

/**
 * A safe request whose query failed for a reason that clears on its own — a replica
 * recovery conflict, a statement or lock timeout, a lost connection, a server restart —
 * answers a retryable 503 rather than an opaque 500. Writes stay unhandled: an earlier
 * statement in the same request may already have committed, so "retry later" would be
 * unsafe advice. The classifier only counts socket errors that a database query carried,
 * so an upstream HTTP reset is never reported as a database outage.
 */
function readDatabaseUnavailableError(
  method: string,
  error: unknown
): DatabaseTemporarilyUnavailableError | undefined {
  if (!SAFE_METHODS.has(method) || !getTransientDatabaseFailure(error)) return undefined
  return new DatabaseTemporarilyUnavailableError()
}

/**
 * Stamps the request id, plus the rate-limit trio when the route consulted a
 * bucket for this request. Applied on both the success and the unhandled-error
 * path so a caller can read its quota from any response — including the 4xx and
 * 5xx ones, which are exactly the responses worth retrying.
 */
function applyResponseHeaders(
  response: NextResponse | Response | undefined,
  request: NextRequest,
  requestId: string
): void {
  if (!response?.headers) return
  response.headers.set('x-request-id', requestId)
  if (
    request.nextUrl?.pathname.startsWith('/api/') &&
    !response.headers.has('Content-Security-Policy')
  ) {
    response.headers.set('Content-Security-Policy', API_CONTENT_SECURITY_POLICY)
  }
  const rateLimit = getRateLimitHeaders(request)
  if (!rateLimit) return
  for (const [name, value] of Object.entries(rateLimit)) {
    response.headers.set(name, value)
  }
}

/**
 * Extracts the 32-hex trace id from a W3C `traceparent` header
 * (`00-<trace-id>-<span-id>-<flags>`) so cross-service log lines can be
 * grepped by the trace id their spans share. Returns undefined for
 * absent or malformed headers and the all-zero (invalid) trace id.
 */
function traceIdFromTraceparent(header: string | null | undefined): string | undefined {
  if (!header) return undefined
  const match = /^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/.exec(header.trim())
  if (!match || match[1] === '00000000000000000000000000000000') return undefined
  return match[1]
}

/**
 * Which official client sent the request, resolved once here so every log line
 * and analytics event in the request carries it. Attribution only: the value
 * is caller-controlled and never feeds authorization.
 */
function clientInfoFor(request: NextRequest) {
  const headers = request?.headers
  if (!headers?.get) return undefined
  return resolveClientInfo(headers, { hasExternalCredentials: hasExternalApiCredentials(headers) })
}

/**
 * The workflow call chain the request arrived with, so a request one workflow
 * makes to run another is attributed to the workflow that made it. Read here,
 * not only in the execute routes that enforce its depth, because the events a
 * nested run emits should know they were nested. Bounded by the same cap the
 * execute routes apply; a chain past it is refused there and truncated here.
 */
function callChainFor(request: NextRequest): readonly string[] | undefined {
  const chain = parseCallChain(request?.headers?.get?.(SIM_VIA_HEADER))
  return chain.length > 0 ? chain.slice(0, MAX_CALL_CHAIN_DEPTH) : undefined
}

/**
 * What a wrapped error hides: a query failure from the database client carries
 * the driver's reason and the Postgres code on its cause, and only the outer
 * message names the query. The shared describer reads the deepest cause and
 * strips bound parameter values, so user data never reaches the log.
 */
function errorDetail(error: unknown): { cause?: string; code?: string; causeStack?: string } {
  if (!(error instanceof Error) || error.cause === undefined) return {}
  const described = describeError(error)
  /** Outside production the deepest cause's stack says where a wrapped failure was raised. */
  const deepest = findCause(
    error,
    (candidate): candidate is Error => candidate instanceof Error && candidate.cause === undefined
  )
  return {
    cause: `${described.name}: ${described.message}`,
    ...(described.code ? { code: described.code } : {}),
    ...(process.env.NODE_ENV !== 'production' && deepest?.stack
      ? { causeStack: redactBoundParameters(deepest.stack) }
      : {}),
  }
}

/**
 * Wraps a Next.js API route handler with centralized error reporting.
 *
 * - Generates a unique request ID and stores it in AsyncLocalStorage so every
 *   logger in the request lifecycle automatically includes it
 * - Logs all 4xx and 5xx responses with method, path, status, duration
 * - Classifies errors after a client disconnect as a normal 499 cancellation
 * - Catches unhandled errors, logs them, and returns a 500 with the request ID
 * - Supports a route-family-specific client-abort response envelope
 * - Supports a route-family-specific unhandled-error response envelope
 * - Attaches `x-request-id`, plus the rate-limit headers when the route
 *   recorded a snapshot for the request
 */
export function withRouteHandler<T>(
  handler: RouteHandler<T>,
  options: RouteHandlerOptions = {}
): RouteHandler<T> {
  return async (request: NextRequest, context: T) => {
    const requestId = generateRequestId()
    const startTime = Date.now()
    const method = request?.method ?? 'UNKNOWN'
    const pathname =
      request?.nextUrl?.pathname ?? new URL(request?.url ?? '/', 'http://localhost').pathname
    const path = options.maskLoggedPath?.(pathname) ?? maskPathCredential(pathname)
    const traceId = traceIdFromTraceparent(request?.headers?.get?.('traceparent'))
    const requestContext = {
      requestId,
      method,
      path,
      traceId,
      client: clientInfoFor(request),
      callChain: callChainFor(request),
      headers: request?.headers,
    }

    const settleInFlight = trackInFlightRequest(requestId, method, path)
    return runWithRequestContext(requestContext, async () => {
      let response: NextResponse | Response
      try {
        response = await withPermissionGroupScope(() => handler(request, context))
      } catch (error) {
        const duration = Date.now() - startTime
        /** A query failure names its bound values in the message; they are user data. */
        const message = redactBoundParameters(getErrorMessage(error, 'Unknown error'))
        const detail = errorDetail(error)
        if (request.signal.aborted) {
          logger.info('Client closed request', { duration, status: 499 })
          response = options.clientAbortResponse
            ? options.clientAbortResponse({ error, requestId })
            : new Response(null, { status: 499 })
          applyResponseHeaders(response, request, requestId)
          return response
        }

        const databaseUnavailable = readDatabaseUnavailableError(method, error)
        const typedError = readTypedError(error) ?? databaseUnavailable
        if (typedError) {
          const typedStatus = typedError.statusCode
          if (typedStatus >= 500) {
            logger.error('Unhandled route error', {
              duration,
              status: typedStatus,
              error: message,
              ...detail,
            })
          } else {
            logger.warn('Typed route error', { duration, status: typedStatus, error: message })
          }
          response = options.typedErrorResponse
            ? options.typedErrorResponse({ error: typedError, requestId, status: typedStatus })
            : NextResponse.json({ error: typedError.message, requestId }, { status: typedStatus })
          if (databaseUnavailable && !response.headers.has('Retry-After')) {
            response.headers.set('Retry-After', ADMISSION_RETRY_AFTER_SECONDS.toString())
          }
          applyResponseHeaders(response, request, requestId)
          return response
        }

        if (options.unhandledErrorResponse) {
          logger.error('Unhandled route error', { duration, error: message, ...detail })
          response = options.unhandledErrorResponse({ error, requestId })
          applyResponseHeaders(response, request, requestId)
          return response
        }

        logger.error('Unhandled route error', { duration, error: message, ...detail })
        response = NextResponse.json({ error: 'Internal server error', requestId }, { status: 500 })
        applyResponseHeaders(response, request, requestId)
        return response
      }

      const status = response?.status ?? 0
      const duration = Date.now() - startTime
      const refusal = readResponseError(response)

      if (status >= 500 && options.degradedStatuses?.includes(status)) {
        logger.info('Degraded response', { status, duration })
      } else if (status >= 500) {
        logger.error('Server error response', { status, duration, ...refusal })
      } else if (status >= 400 && options.expectedStatuses?.includes(status)) {
        logger.info('Expected client error response', { status, duration })
      } else if (status >= 400 && refusal?.expected) {
        logger.info('Expected client error response', { status, duration, ...refusal })
      } else if (status >= 400) {
        logger.warn('Client error response', { status, duration, ...refusal })
      } else if (status > 0) {
        logger.info('OK', { status, duration })
      }

      applyResponseHeaders(response, request, requestId)
      return response
    }).finally(settleInFlight)
  }
}
