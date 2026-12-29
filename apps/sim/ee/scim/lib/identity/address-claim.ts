import {
  account,
  apiKey,
  member,
  oauthAccessToken,
  oauthTokenFamily,
  session,
  user,
} from '@sim/db/schema'
import { and, eq, sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'

/**
 * Whether someone can act as the account: a linked provider, a session, a personal API key or an
 * OAuth grant. Each counts alone, since disconnecting a provider leaves the others working. A
 * password is no such sign, as it opens no session until the address is verified.
 *
 * Correlated on `user`: use it in a `where`, or in the fields of a select that joins `user`.
 */
export const accountInUse = sql<boolean>`(
  exists (select 1 from ${account} where ${account.userId} = ${user.id} and ${account.providerId} <> 'credential')
  or exists (select 1 from ${session} where ${session.userId} = ${user.id})
  or exists (select 1 from ${apiKey} where ${apiKey.userId} = ${user.id} and ${apiKey.type} = 'personal')
  or exists (select 1 from ${oauthTokenFamily} where ${oauthTokenFamily.userId} = ${user.id})
  or exists (select 1 from ${oauthAccessToken} where ${oauthAccessToken.userId} = ${user.id})
)`

/**
 * Whether a person, not the directory, holds an account's address: they verified it, they set a
 * password, the account is in use, or they own an organization.
 *
 * Whoever reads an account's mailbox can sign in to it. Owning the domain proves nothing about
 * who reads one mailbox in it, so a directory may move only an address nobody has claimed, such
 * as that of an account it created and nobody has used. An owner counts even before their first
 * sign-in, or an administrator could take the organization over through the directory.
 *
 * Correlated on `user`, as {@link accountInUse} is.
 */
export const addressClaimed = sql<boolean>`(
  ${user.emailVerified}
  or exists (select 1 from ${account} where ${account.userId} = ${user.id} and ${account.providerId} = 'credential')
  or exists (select 1 from ${member} where ${member.userId} = ${user.id} and ${member.role} = 'owner')
  or ${accountInUse}
)`

/** {@link addressClaimed} for one account. */
export async function isAddressClaimed(tx: DbOrTx, userId: string): Promise<boolean> {
  const [claimed] = await tx
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.id, userId), addressClaimed))
    .limit(1)
  return Boolean(claimed)
}
