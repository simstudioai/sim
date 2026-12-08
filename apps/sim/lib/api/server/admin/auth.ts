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
  const rootKey = request.headers.get('x-admin-key')
  const authorization = request.headers.get('authorization')
  if (request.headers.has('x-api-key') || (rootKey !== null && authorization !== null))
    throw new InternalUnauthenticatedError('Provide one Admin credential')
  if (rootKey !== null) {
    if (!env.ADMIN_API_KEY || !safeCompare(rootKey, env.ADMIN_API_KEY))
      throw new InternalUnauthenticatedError('Invalid Admin credential')
    return { kind: 'admin', credential: { kind: 'environment' }, access: 'write' }
  }
  const token = parseBearerToken(request.headers)
  if (!token) throw new InternalUnauthenticatedError('Admin credential required')
  try {
    return await authenticateAdminCredential(token)
  } catch (error) {
    if (error instanceof InvalidAdminCredentialError)
      throw new InternalUnauthenticatedError(error.message)
    throw error
  }
}
