import type { AdminPrincipal } from '@sim/auth/principal'
import type { NextRequest } from 'next/server'
import { adminApiAuth } from '@/lib/api/server/admin/auth'
import { InternalUnauthenticatedError } from '@/lib/api/server/routes/internal-json-route'
import { env } from '@/lib/core/config/env'

type AdminAuthResult =
  | { authenticated: true; principal: AdminPrincipal }
  | { authenticated: false; error: string; notConfigured?: boolean }

/** Both Admin adapters share deployment-key and service-key authentication. */
export async function authenticateAdminRequest(request: NextRequest): Promise<AdminAuthResult> {
  if (!env.ADMIN_API_KEY && !request.headers.has('authorization')) {
    return { authenticated: false, error: 'Admin API is not configured', notConfigured: true }
  }
  try {
    return { authenticated: true, principal: await adminApiAuth.authenticate(request) }
  } catch (error) {
    if (error instanceof InternalUnauthenticatedError) {
      return { authenticated: false, error: error.message }
    }
    throw error
  }
}
