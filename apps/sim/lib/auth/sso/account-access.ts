import { member, ssoProvider } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import type { GenericEndpointContext } from 'better-auth'
import { APIError } from 'better-auth/api'
import { eq } from 'drizzle-orm'
import { getAuthDatabase } from '@/lib/auth/database-context'
import { getSsoStartingApproval, resolveSsoCallbackProvider } from '@/lib/auth/sso/callback-context'
import { isSsoCallbackPath } from '@/lib/auth/sso/callback-provider'

const logger = createLogger('SsoAccountAccess')

interface ProviderAuthority {
  organizationId: string | null
  ownerApprovedAt: Date | null
}

interface AccountMembership {
  organizationId: string
  role: string
}

export type SsoAccountRefusal = 'organization-conflict' | 'owner-approval-required'

/**
 * Why a provider may not sign in to an existing account, or null when it may.
 *
 * Any organization admin can point a provider at an identity provider they run, so a verified
 * domain vouches only for accounts that admin already has authority over: never one that belongs to
 * another organization, and never the owner's until an owner has approved the provider. A provider
 * bound to no organization is registered by the deployment's operator, who is trusted.
 *
 * @param startingApproval - the approval the callback started under, which must still be the current
 * one; see `recordSsoStartingApproval`. Without it the provider counts as unapproved.
 */
export function ssoAccountRefusal(
  provider: ProviderAuthority,
  memberships: AccountMembership[],
  startingApproval?: Date | null
): SsoAccountRefusal | null {
  if (!provider.organizationId) return null
  if (memberships.some((held) => held.organizationId !== provider.organizationId)) {
    return 'organization-conflict'
  }
  const approved =
    provider.ownerApprovedAt !== null &&
    provider.ownerApprovedAt.getTime() === startingApproval?.getTime()
  if (!approved && memberships.some((held) => held.role === 'owner')) {
    return 'owner-approval-required'
  }
  return null
}

/**
 * Refuses linking an SSO identity to an account its provider may not sign in to. Better Auth stores
 * the link before any session exists, so admission alone would leave a refused identity attached.
 *
 * @param context - the Better Auth endpoint context the write runs under; links made outside an SSO
 * callback pass through untouched.
 */
export async function refuseSsoCallbackLink(
  userId: string,
  context: GenericEndpointContext | null
): Promise<void> {
  if (!context || !isSsoCallbackPath(context.path)) return

  const providerId = await resolveSsoCallbackProvider(context)
  const rows = providerId
    ? await getAuthDatabase()
        .select({
          organizationId: ssoProvider.organizationId,
          ownerApprovedAt: ssoProvider.ownerApprovedAt,
          membership: { organizationId: member.organizationId, role: member.role },
        })
        .from(ssoProvider)
        .leftJoin(member, eq(member.userId, userId))
        .where(eq(ssoProvider.providerId, providerId))
    : []
  const provider = rows[0]
  const reason = provider
    ? ssoAccountRefusal(
        provider,
        rows.flatMap((row) => row.membership ?? []),
        await getSsoStartingApproval()
      )
    : 'provider-not-found'
  if (!reason) return

  logger.warn('Refusing to link an SSO identity to an existing account', {
    userId,
    providerId,
    reason,
  })
  /** Better Auth answers any refused link with its own `unable to link account` redirect. */
  throw new APIError('FORBIDDEN', { message: 'This provider cannot sign in to this account.' })
}
