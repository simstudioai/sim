import type { AdminPrincipal } from '@sim/auth/principal'
import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { adminApiAuth } from '@/lib/api/server/admin/auth'

/**
 * Admin authentication plus the human the deployment-key holder asserts. The email is audit
 * attribution, not proof of a person: the key already grants full Admin access. A service
 * credential never carries one, so it cannot manage credentials (403 from the use case). Issued
 * credentials outlive a rotated deployment key, so after a leak revoke them too.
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
