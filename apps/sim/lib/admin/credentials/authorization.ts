import type { AdminCredentialAccess, Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { adminServiceCredential } from '@sim/db/schema'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { adminCredentialAudience } from '@/lib/admin/credentials/authentication'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/** Rechecks current service authority at operation admission. @public */
export async function requireAdminAccess(
  principal: Principal,
  access: AdminCredentialAccess
): Promise<void> {
  if (principal.kind !== 'admin')
    throw new OrchestrationError('forbidden', 'Admin credential required')
  if (principal.credential.kind === 'environment') return
  const [credential] = await db
    .select({ access: adminServiceCredential.access })
    .from(adminServiceCredential)
    .where(
      and(
        eq(adminServiceCredential.id, principal.credential.credentialId),
        eq(adminServiceCredential.audience, adminCredentialAudience()),
        isNull(adminServiceCredential.revokedAt),
        gt(adminServiceCredential.expiresAt, new Date())
      )
    )
    .limit(1)
  if (
    !credential ||
    (access === 'write' && (principal.access !== 'write' || credential.access !== 'write'))
  ) {
    throw new OrchestrationError('forbidden', 'Admin credential access unavailable')
  }
}
