import { user } from '@sim/db/schema'
import { normalizeEmail } from '@sim/utils/string'
import { and, eq, sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { isAddressClaimed } from '@/ee/scim/lib/identity/address-claim'
import { assertDomainOwned, assertEmailAvailable } from '@/ee/scim/lib/identity/resolve-user'

/**
 * Writes the directory's view of who a person is onto their Sim account.
 *
 * Shared by an attribute update and by relinking a recreated identity, so a
 * rename that arrives as delete-and-recreate lands the same way as one that
 * arrives as a PATCH. The address moves only while nobody has claimed it (see
 * {@link isAddressClaimed}), and only to one the organization owns the domain of
 * and nobody else holds. Returns whether it moved; there is no session or grant
 * to revoke then, since holding one is a claim.
 */
export async function syncAccountIdentityTx(
  tx: DbOrTx,
  params: { userId: string; organizationId: string; email: string; name: string }
): Promise<boolean> {
  /** Locked before the claim is read: whatever claims an address writes this row or references it. */
  const [diverged] = await tx
    .select({ id: user.id })
    .from(user)
    .where(
      and(
        eq(user.id, params.userId),
        sql`lower(trim(${user.email})) <> ${normalizeEmail(params.email)}`
      )
    )
    .limit(1)
    .for('update')
  const emailChanged = Boolean(diverged) && !(await isAddressClaimed(tx, params.userId))
  if (emailChanged) {
    await assertDomainOwned(tx, params.organizationId, params.email)
    await assertEmailAvailable(tx, params.email, params.userId)
  }
  await tx
    .update(user)
    .set({
      name: params.name,
      ...(emailChanged
        ? { email: params.email, normalizedEmail: normalizeEmail(params.email) }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(user.id, params.userId))
  return emailChanged
}
