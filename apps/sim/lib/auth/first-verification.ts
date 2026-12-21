import { account, user } from '@sim/db/schema'
import { and, eq, ne } from 'drizzle-orm'
import { revokeUserOAuthGrants } from '@/lib/auth/oauth-access-token'
import type { DbOrTx } from '@/lib/db/types'
import { isEmailVerificationEffectivelyEnabled } from '@/lib/messaging/email/verification'
import {
  revokePersonalApiKeysTx,
  revokeUserSessionsTx,
} from '@/lib/organizations/members/revocation'

/**
 * What proved an account's email the first time it is verified.
 * - `sign-in`: a new sign-in through `providerId` (none for an emailed sign-in code). The account
 *   may have been made by someone else under this address, so only that sign-in stays.
 * - `session`: a code or link used from the account's own session, which therefore already holds
 *   it. Its other sessions end; its sign-in methods are its own.
 */
export type FirstVerificationProof =
  | { kind: 'sign-in'; providerId: string | null; keepSessionId?: string }
  | { kind: 'session'; sessionId: string | null }

/**
 * Takes back the access an account gathered before its email was first proven, in the caller's
 * transaction and before it marks the account verified. While an account is unverified, nothing
 * it holds proves who owns the address, and verifying it would make all of it verified access to
 * the owner's account. Returns false, changing nothing, once the account is verified, and where
 * verification codes cannot be sent, as every password account there is unverified.
 */
export async function revokeAccessBeforeFirstVerification(
  tx: DbOrTx,
  userId: string,
  proof: FirstVerificationProof
): Promise<boolean> {
  if (!isEmailVerificationEffectivelyEnabled()) return false
  const [current] = await tx
    .select({ emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, userId))
    .for('update')
  if (!current || current.emailVerified) return false

  if (proof.kind === 'session') {
    await revokeUserSessionsTx(tx, { userId, spareSessionId: proof.sessionId ?? undefined })
    return true
  }
  await tx
    .delete(account)
    .where(
      and(
        eq(account.userId, userId),
        proof.providerId ? ne(account.providerId, proof.providerId) : undefined
      )
    )
  await revokeUserSessionsTx(tx, { userId, spareSessionId: proof.keepSessionId })
  await revokeUserOAuthGrants(userId, tx)
  await revokePersonalApiKeysTx(tx, { userId })
  return true
}
