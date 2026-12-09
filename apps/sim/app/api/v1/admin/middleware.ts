import type { AdminCredentialAccess } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import type { NextRequest, NextResponse } from 'next/server'
import { setAdminRequestPrincipal } from '@/lib/admin/credentials/request-principal'
import { adminApiRateLimit } from '@/lib/api/server/admin'
import { authenticateAdminRequest } from '@/app/api/v1/admin/auth'
import {
  adminForbiddenResponse,
  adminNotConfiguredResponse,
  adminRateLimitedResponse,
  adminUnauthorizedResponse,
} from '@/app/api/v1/admin/responses'

const logger = createLogger('AdminMiddleware')

export type AdminRouteHandler = (request: NextRequest) => Promise<NextResponse>

export type AdminRouteHandlerWithParams<TParams> = (
  request: NextRequest,
  context: { params: Promise<TParams> }
) => Promise<NextResponse>

/**
 * Returns the refusal (unauthenticated, read-only for a write, or over the caller's Admin request
 * budget), or null once the request's principal is recorded.
 */
async function refuseAdminRequest(
  request: NextRequest,
  readAccess: AdminCredentialAccess
): Promise<NextResponse | null> {
  const auth = await authenticateAdminRequest(request)
  if (!auth.authenticated) {
    return auth.notConfigured ? adminNotConfiguredResponse() : adminUnauthorizedResponse(auth.error)
  }

  const { principal } = auth
  const requiredAccess = ['GET', 'HEAD'].includes(request.method) ? readAccess : 'write'
  if (requiredAccess === 'write' && principal.access !== 'write') {
    return adminForbiddenResponse('Full Admin access required')
  }

  const limited = await adminApiRateLimit.enforce(request, principal)
  if (limited) return adminRateLimitedResponse(limited)

  if (principal.credential.kind === 'service') {
    logger.info('Admin service credential request', {
      credentialId: principal.credential.credentialId,
      method: request.method,
      path: request.nextUrl.pathname,
    })
  }
  setAdminRequestPrincipal(request, principal)
  return null
}

/**
 * Wrap a route handler with admin authentication.
 * GET and HEAD admit read-only credentials; every other method requires full access.
 */
export function withAdminAuth(handler: AdminRouteHandler): AdminRouteHandler {
  return async (request) => (await refuseAdminRequest(request, 'read')) ?? handler(request)
}

/** {@link withAdminAuth} for a route with params. */
export function withAdminAuthParams<TParams>(
  handler: AdminRouteHandlerWithParams<TParams>
): AdminRouteHandlerWithParams<TParams> {
  return async (request, context) =>
    (await refuseAdminRequest(request, 'read')) ?? handler(request, context)
}

/**
 * {@link withAdminAuth} for a GET that returns secrets (raw workflow state, outbox payloads,
 * redeemable codes) or writes (audit replay): every method requires full access.
 */
export function withFullAdminAuth(handler: AdminRouteHandler): AdminRouteHandler {
  return async (request) => (await refuseAdminRequest(request, 'write')) ?? handler(request)
}

/** {@link withFullAdminAuth} for a route with params. */
export function withFullAdminAuthParams<TParams>(
  handler: AdminRouteHandlerWithParams<TParams>
): AdminRouteHandlerWithParams<TParams> {
  return async (request, context) =>
    (await refuseAdminRequest(request, 'write')) ?? handler(request, context)
}
