import type { AdminPrincipal } from '@sim/auth/principal'
import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { adminApiAuth } from '@/lib/api/server/admin/auth'

/**
 * Admin authentication plus the human the dashboard asserts. The asserted email is attached only
 * to the deployment key, which only the server-side Admin dashboard holds; a service credential
 * never carries one. Whether an operation needs a human is the use case's decision (403).
 */
export const adminDashboardAuth = {
  async authenticate(request: NextRequest): Promise<AdminPrincipal> {
    const principal = await adminApiAuth.authenticate(request)
    if (principal.credential.kind !== 'environment') return principal
    const email = z
      .string()
      .trim()
      .toLowerCase()
      .email()
      .safeParse(request.headers.get('x-admin-email'))
    if (!email.success) return principal
    return { ...principal, credential: { kind: 'environment', humanEmail: email.data } }
  },
}
