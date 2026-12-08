import type { AdminPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { adminServiceCredential } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { env } from '@/lib/core/config/env'

export class InvalidAdminCredentialError extends Error {
  constructor() {
    super('Invalid Admin credential')
    this.name = 'InvalidAdminCredentialError'
  }
}

/** Deployment identity is server configuration, never an incoming Host header. */
export function adminCredentialAudience(): string {
  return new URL(env.NEXT_PUBLIC_APP_URL).origin
}

/** Validates digest-only service authority with no credential cache. */
export async function authenticateAdminCredential(secret: string): Promise<AdminPrincipal> {
  if (!/^sim_admin_[A-Za-z0-9_-]{43}$/.test(secret)) throw new InvalidAdminCredentialError()
  const [credential] = await db
    .select({ id: adminServiceCredential.id, access: adminServiceCredential.access })
    .from(adminServiceCredential)
    .where(
      and(
        eq(adminServiceCredential.tokenHash, sha256Hex(secret)),
        eq(adminServiceCredential.audience, adminCredentialAudience()),
        isNull(adminServiceCredential.revokedAt),
        gt(adminServiceCredential.expiresAt, new Date())
      )
    )
    .limit(1)
  if (!credential || !['read', 'write'].includes(credential.access))
    throw new InvalidAdminCredentialError()
  return {
    kind: 'admin',
    credential: { kind: 'service', credentialId: credential.id },
    access: credential.access,
  }
}
