import { env } from '@/lib/core/config/env'
import {
  isGithubAuthDisabled,
  isGoogleAuthDisabled,
  isMicrosoftAuthDisabled,
} from '@/lib/core/config/env-flags'
import { microsoftSignInProviderOptions } from '@/lib/credentials/microsoft-endpoints'
import { isEmailVerificationEffectivelyEnabled } from '@/lib/messaging/email/verification'

export async function getOAuthProviderStatus() {
  const githubAvailable =
    !!(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) && !isGithubAuthDisabled

  const googleAvailable =
    !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) && !isGoogleAuthDisabled

  const microsoftAvailable =
    !!(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET) &&
    !isMicrosoftAuthDisabled &&
    microsoftSignInProviderOptions() !== null

  return { githubAvailable, googleAvailable, microsoftAvailable }
}

/**
 * How a signed-in person can verify their email here: with a code, by signing in again through
 * a provider that vouches for the address (Google or GitHub, which may link to an existing
 * account), or not at all. Microsoft is left out: it links only when Entra asserts the domain.
 */
export type EmailVerificationRoute =
  | { kind: 'code' }
  | { kind: 'sign_in'; providers: string[] }
  | { kind: 'none' }

/** Resolves on the server which {@link EmailVerificationRoute} this deployment offers. */
export async function resolveEmailVerificationRoute(): Promise<EmailVerificationRoute> {
  if (isEmailVerificationEffectivelyEnabled()) return { kind: 'code' }
  const { googleAvailable, githubAvailable } = await getOAuthProviderStatus()
  const providers = [...(googleAvailable ? ['Google'] : []), ...(githubAvailable ? ['GitHub'] : [])]
  return providers.length > 0 ? { kind: 'sign_in', providers } : { kind: 'none' }
}
