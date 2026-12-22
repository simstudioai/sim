import { account, ssoProvider, twoFactor, user } from '@sim/db/schema'
import { and, desc, eq, exists, inArray, ne, or } from 'drizzle-orm'
import { SIGN_IN_PROVIDER_IDS } from '@/lib/auth/constants'
import { revokeUserOAuthGrants } from '@/lib/auth/oauth-access-token'
import { getBaseUrl } from '@/lib/core/utils/urls'
import type { DbOrTx } from '@/lib/db/types'
import { isEmailVerificationEffectivelyEnabled } from '@/lib/messaging/email/verification'
import {
  revokePersonalApiKeysTx,
  revokeUserSessionsTx,
} from '@/lib/organizations/members/revocation'

/**
 * Names the unverified account this browser just proved a sign-in method of, and the method: its
 * password (`credential`), or the provider that signed it in. An emailed code proves the mailbox,
 * not the method, so verifying without a session keeps the method only when it comes with this.
 * Signed, and kept a day so a late resend still counts. On https it takes the `__Host-` prefix, so
 * no other subdomain can set it.
 */
function signInProofCookie(): { name: string; secure: boolean } {
  const secure = getBaseUrl().startsWith('https://')
  return { name: `${secure ? '__Host-' : ''}sim.sign_in_proof`, secure }
}

interface SignedCookieWriter {
  context: { secret: string }
  setSignedCookie: (
    name: string,
    value: string,
    secret: string,
    options: Record<string, unknown>
  ) => unknown
}

/** Records that this browser signed in to `userId` by `providerId`; see {@link signInProofCookie}. */
export async function rememberSignInProof(
  ctx: SignedCookieWriter,
  userId: string,
  providerId: string
): Promise<void> {
  const { name, secure } = signInProofCookie()
  await ctx.setSignedCookie(name, `${userId}:${providerId}`, ctx.context.secret, {
    path: '/',
    maxAge: 24 * 60 * 60,
    httpOnly: true,
    sameSite: 'lax',
    secure,
  })
}

/** The sign-in method of `userId` this browser proved, or null; see {@link signInProofCookie}. */
export async function readSignInProof(
  readSignedCookie: (name: string) => Promise<unknown> | null,
  userId: string
): Promise<string | null> {
  const proof = await readSignedCookie(signInProofCookie().name)
  const prefix = `${userId}:`
  return typeof proof === 'string' && proof.startsWith(prefix) ? proof.slice(prefix.length) : null
}

/**
 * What proved an account's email the first time it is verified.
 * - `sign-in`: a new sign-in through `providerId`: a provider's callback, a code entered in the
 *   browser that proved the password (`credential`) or signed in with the provider, or none for any
 *   other emailed code. The account may have been made by someone else under this address, so of its
 *   sign-in methods only that one stays.
 * - `session`: a code or link used from the account's own session. An unverified account can only
 *   be entered by a method it was made with, so its sign-in methods are its own; its other
 *   sessions end.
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
  /** The row this sign-in just linked or refreshed, not an older one of the same provider. */
  const [proving] = proof.providerId
    ? await tx
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.userId, userId), eq(account.providerId, proof.providerId)))
        .orderBy(desc(account.updatedAt))
        .limit(1)
    : []
  /** Sign-in methods only: connected integrations hold no way into the account. */
  const isSignInMethod = or(
    inArray(account.providerId, ['credential', ...SIGN_IN_PROVIDER_IDS]),
    exists(
      tx
        .select({ id: ssoProvider.id })
        .from(ssoProvider)
        .where(eq(ssoProvider.providerId, account.providerId))
    )
  )
  await tx
    .delete(account)
    .where(
      and(
        eq(account.userId, userId),
        isSignInMethod,
        proving ? ne(account.id, proving.id) : undefined
      )
    )
  await tx.delete(twoFactor).where(eq(twoFactor.userId, userId))
  await tx.update(user).set({ twoFactorEnabled: false }).where(eq(user.id, userId))
  await revokeUserSessionsTx(tx, { userId, spareSessionId: proof.keepSessionId })
  await revokeUserOAuthGrants(userId, tx)
  await revokePersonalApiKeysTx(tx, { userId })
  return true
}
