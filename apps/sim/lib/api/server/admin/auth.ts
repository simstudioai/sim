import type { AdminPrincipal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import type { NextRequest } from 'next/server'
import {
  authenticateAdminCredential,
  InvalidAdminCredentialError,
} from '@/lib/admin/credentials/authentication'
import { InternalUnauthenticatedError } from '@/lib/api/server/routes/internal-json-route'
import { parseBearerToken } from '@/lib/auth/oauth-access-token'
import { env } from '@/lib/core/config/env'

const logger = createLogger('AdminAuth')

/** The deployment has no `ADMIN_API_KEY`, so the whole Admin API is off. */
export class AdminApiNotConfiguredError extends InternalUnauthenticatedError {
  constructor() {
    super('Admin API is not configured')
    this.name = 'AdminApiNotConfiguredError'
  }
}

/** Shared authentication for Admin routes and operation adapters. */
export const adminApiAuth = {
  async authenticate(request: NextRequest): Promise<AdminPrincipal> {
    try {
      return await authenticateAdminHeaders(request)
    } catch (error) {
      // Never log the presented key or any part of it.
      if (error instanceof InternalUnauthenticatedError)
        logger.warn('Admin authentication rejected', {
          path: request.nextUrl.pathname,
          reason: error.message,
        })
      throw error
    }
  },
}

async function authenticateAdminHeaders(request: NextRequest): Promise<AdminPrincipal> {
  // Unsetting the deployment key turns off the whole Admin API, issued service credentials included.
  if (!env.ADMIN_API_KEY) throw new AdminApiNotConfiguredError()
  // Decides alone when present: an Authorization header beside it may belong to a fronting proxy.
  const rootKey = request.headers.get('x-admin-key')
  if (rootKey) {
    if (!safeCompare(rootKey, env.ADMIN_API_KEY))
      throw new InternalUnauthenticatedError('Invalid admin API key')
    return { kind: 'admin', credential: { kind: 'environment' }, access: 'write' }
  }
  const token = parseBearerToken(request.headers)
  if (!token)
    throw new InternalUnauthenticatedError('Admin API key required. Provide x-admin-key header.')
  try {
    return await authenticateAdminCredential(token)
  } catch (error) {
    if (error instanceof InvalidAdminCredentialError)
      throw new InternalUnauthenticatedError(error.message)
    throw error
  }
}
