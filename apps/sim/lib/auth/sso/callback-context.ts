import { defineRequestState } from '@better-auth/core/context'
import { ssoProvider } from '@sim/db/schema'
import type { GenericEndpointContext } from 'better-auth'
import { getOAuthState } from 'better-auth/api'
import { eq } from 'drizzle-orm'
import { getAuthDatabase } from '@/lib/auth/database-context'
import { resolveSsoCallbackProviderId } from '@/lib/auth/sso/callback-provider'

/** The owner approval the callback's provider held before Better Auth read its settings. */
const startingApproval = defineRequestState<Date | null>(() => null)

export const getSsoStartingApproval = startingApproval.get

/** The provider an SSO callback is signing in through, or undefined outside one. */
export async function resolveSsoCallbackProvider(
  context: Pick<GenericEndpointContext, 'path' | 'params'>
): Promise<string | undefined> {
  return resolveSsoCallbackProviderId({
    path: context.path,
    routeProviderId: context.params?.providerId,
    stateProviderId:
      context.path === '/sso/callback' ? (await getOAuthState())?.ssoProviderId : undefined,
  })
}

/**
 * Records the approval an SSO callback starts under. A provider can stall its answer while its
 * settings are replaced and approved, and the callback would still act on the settings it loaded, so
 * an approval counts only if it is the same one at the end. On the shared `/sso/callback` the
 * provider is not known yet, which leaves no approval to match.
 */
export async function recordSsoStartingApproval(
  context: Pick<GenericEndpointContext, 'path' | 'params'>
): Promise<void> {
  const providerId = await resolveSsoCallbackProvider(context)
  if (!providerId) return
  const [provider] = await getAuthDatabase()
    .select({ ownerApprovedAt: ssoProvider.ownerApprovedAt })
    .from(ssoProvider)
    .where(eq(ssoProvider.providerId, providerId))
    .limit(1)
  await startingApproval.set(provider?.ownerApprovedAt ?? null)
}
