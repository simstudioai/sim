import { useContext } from 'react'
import { oauthProviderClient } from '@better-auth/oauth-provider/client'
import { ssoClient } from '@better-auth/sso/client'
import { stripeClient } from '@better-auth/stripe/client'
import type { BetterAuthClientPlugin } from 'better-auth/client'
import {
  adminClient,
  customSessionClient,
  emailOTPClient,
  genericOAuthClient,
  organizationClient,
  twoFactorClient,
} from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'
import type { auth } from '@/lib/auth'
import { SessionContext, type SessionHookResult } from '@/lib/auth/session-context'
import type { twoFactorGuardPlugin } from '@/lib/auth/two-factor/guard'
import { isBillingEnabled, isOrganizationsEnabled, isSsoEnabled } from '@/lib/core/config/env-flags'
import { getBaseUrl, getBrowserOrigin } from '@/lib/core/utils/urls'

/** Types Sim's two-factor endpoints: `client.twoFactor.setup` and `client.admin.resetTwoFactor`. */
const twoFactorGuardClient = () =>
  ({
    id: 'sim-two-factor-guard',
    $InferServerPlugin: {} as ReturnType<typeof twoFactorGuardPlugin>,
    /** A call without a body is sent as GET unless its method is declared here. */
    pathMethods: {
      '/two-factor/setup': 'POST',
      '/admin/reset-two-factor': 'POST',
    },
  }) satisfies BetterAuthClientPlugin

function getAuthBaseUrl(): string {
  return getBrowserOrigin() ?? getBaseUrl()
}

export const client = createAuthClient({
  baseURL: getAuthBaseUrl(),
  plugins: [
    adminClient(),
    emailOTPClient(),
    genericOAuthClient(),
    /**
     * Types the `/oauth2/*` endpoints and forwards the signed authorize query
     * from the consent page's URL as `oauth_query` on the consent call. Inert on
     * every other page, so it does not need the deployment gate.
     */
    oauthProviderClient(),
    customSessionClient<typeof auth>(),
    /**
     * Types `client.twoFactor.*`. Challenged sign-ins are routed by the sign-in forms themselves
     * (they read `twoFactorRedirect` off the response), so no global redirect is configured here.
     */
    twoFactorClient(),
    twoFactorGuardClient(),
    ...(isBillingEnabled
      ? [
          stripeClient({
            subscription: true, // Enable subscription management
          }),
        ]
      : []),
    ...(isOrganizationsEnabled ? [organizationClient()] : []),
    ...(isSsoEnabled ? [ssoClient()] : []),
  ],
})

/**
 * The viewer's session. Where the server seeded it (the Platform shell), server HTML and hydration
 * already name the viewer, so a view that reads browser storage for that viewer reads it through
 * `useClientStored`.
 */
export function useSession(): SessionHookResult {
  const ctx = useContext(SessionContext)
  if (!ctx) {
    throw new Error(
      'SessionProvider is not mounted. Wrap your app with <SessionProvider> from @/lib/auth/session-provider.'
    )
  }
  return ctx
}

export const useSubscription = () => {
  return {
    list: client.subscription?.list,
    upgrade: client.subscription?.upgrade,
    cancel: client.subscription?.cancel,
    restore: client.subscription?.restore,
  }
}

export const { signOut } = client
