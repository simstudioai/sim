import type { AdminPrincipal } from '@sim/auth/principal'
import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { adminApiAuth } from '@/lib/api/server/admin/auth'
import { InternalUnauthenticatedError } from '@/lib/api/server/routes/internal-json-route'

/** Trusts human identity only from the authenticated, server-only Admin dashboard bridge. */
export const adminDashboardAuth = {
  async authenticate(request: NextRequest): Promise<AdminPrincipal> {
    const principal = await adminApiAuth.authenticate(request)
    const email = z
      .string()
      .trim()
      .toLowerCase()
      .email()
      .safeParse(request.headers.get('x-admin-email'))
    if (principal.credential.kind !== 'environment' || !email.success) {
      throw new InternalUnauthenticatedError('Authenticated Admin dashboard session required')
    }
    return { ...principal, credential: { kind: 'environment', humanEmail: email.data } }
  },
}
