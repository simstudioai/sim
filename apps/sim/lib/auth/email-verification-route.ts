import { hasSignInCapableSsoProviderForEmail } from '@/lib/auth/sso/verified-provider'
import { isEmailPasswordAuthEnabled, isSsoEnabled } from '@/lib/core/config/env-flags'
import { isEmailVerificationEffectivelyEnabled } from '@/lib/messaging/email/verification'
import { getOAuthProviderStatus } from '@/app/(auth)/components/oauth-provider-checker'

/**
 * How a signed-in person can verify their email here: with a code, by signing in again through
 * a provider that vouches for the address (an organization's identity provider, Google or GitHub,
 * which link to the existing account), or not at all. Microsoft is left out: it vouches for an
 * address only when Entra asserts the domain.
 */
export type EmailVerificationRoute =
  | { kind: 'code' }
  /** `providers` reads as part of a sentence: `SSO, Google, or GitHub`. */
  | { kind: 'sign_in'; providers: string }
  | { kind: 'none' }

/** What a signed-in person must do before a page that needs a verified email lets them in. */
export interface EmailVerificationStep {
  email: string
  route: Exclude<EmailVerificationRoute, { kind: 'none' }>
}

const providerList = new Intl.ListFormat('en', { type: 'disjunction' })

/**
 * Whether this deployment can email someone a code to verify their address with. Codes go through
 * the email sign-in endpoints, so turning email sign-in off turns them off too.
 */
export function canSendVerificationCodes(): boolean {
  return isEmailPasswordAuthEnabled && isEmailVerificationEffectivelyEnabled()
}

/**
 * Resolves on the server which {@link EmailVerificationRoute} this deployment offers `email`. SSO
 * counts only for an address on a provider's verified domain: signing in elsewhere verifies nothing.
 */
export async function resolveEmailVerificationRoute(
  email: string
): Promise<EmailVerificationRoute> {
  if (canSendVerificationCodes()) return { kind: 'code' }
  const [{ googleAvailable, githubAvailable }, ssoAvailable] = await Promise.all([
    getOAuthProviderStatus(),
    isSsoEnabled && hasSignInCapableSsoProviderForEmail(email),
  ])
  const providers = [
    ...(ssoAvailable ? ['SSO'] : []),
    ...(googleAvailable ? ['Google'] : []),
    ...(githubAvailable ? ['GitHub'] : []),
  ]
  return providers.length > 0
    ? { kind: 'sign_in', providers: providerList.format(providers) }
    : { kind: 'none' }
}
