import type { AdminPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { foldedEmail, user } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import type { AdminMutationActor } from '@/lib/admin/dashboard'
import type { PersonalOrganizationAuditActor } from '@/lib/organizations/lifecycle-audit'

/**
 * Who an Admin action is recorded as taken by: a service credential by its id, otherwise the
 * asserted dashboard human the authenticated credential carries, matched to their Sim account when
 * they have one. Attribution, not authority.
 */
export async function resolveAdminActor(
  credential: AdminPrincipal['credential'] | undefined
): Promise<AdminMutationActor> {
  if (credential?.kind === 'service') {
    return {
      id: null,
      name: `Admin service credential ${credential.credentialId}`,
      email: null,
    }
  }
  const email = credential?.humanEmail
  if (!email) return { id: null, name: 'Admin API', email: null }
  const [admin] = await db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(eq(foldedEmail(user.email), email))
    .limit(1)
  return admin ?? { id: null, name: 'Admin Panel', email }
}

/**
 * The same actor as membership changes record it: the admin's Sim account when they have one,
 * otherwise the label {@link resolveAdminActor} gave the credential.
 */
export function toMembershipActor(actor: AdminMutationActor): PersonalOrganizationAuditActor {
  return actor.id ? { type: 'user', userId: actor.id } : { type: 'system', name: actor.name }
}
