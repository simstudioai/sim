import type { AdminPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { foldedEmail, user } from '@sim/db/schema'
import { normalizeEmail } from '@sim/utils/string'
import { eq } from 'drizzle-orm'
import type { AdminMutationActor } from '@/lib/admin/dashboard'

/**
 * Who an Admin action is recorded as taken by: a service credential by its id, otherwise the
 * asserted dashboard human, matched to their Sim account when they have one. Attribution, not
 * authority.
 *
 * @param humanEmail - The asserted human; defaults to the environment credential's own.
 */
export async function resolveAdminActor(
  credential: AdminPrincipal['credential'] | undefined,
  humanEmail: string | null = credential?.kind === 'environment'
    ? (credential.humanEmail ?? null)
    : null
): Promise<AdminMutationActor> {
  if (credential?.kind === 'service') {
    return {
      id: null,
      name: `Admin service credential ${credential.credentialId}`,
      email: null,
    }
  }
  const email = humanEmail ? normalizeEmail(humanEmail) : ''
  if (!email) return { id: null, name: 'Admin API', email: null }
  const [admin] = await db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(eq(foldedEmail(user.email), email))
    .limit(1)
  return admin ?? { id: null, name: 'Admin Panel', email }
}
