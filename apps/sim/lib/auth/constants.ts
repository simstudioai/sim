/**
 * Provider IDs permitted to authenticate (create or link a session) through the
 * unauthenticated sign-in endpoints `/sign-in/social` and `/sign-in/oauth2`.
 *
 * Only first-party login providers that verify email ownership belong here.
 * Integration connectors (Salesforce, Jira, the Microsoft/Google work
 * connectors, etc.) are deliberately excluded: they are connected exclusively
 * through the authenticated `/oauth2/link` flow, which binds the new account to
 * the current session user and never mints a session. Allowing a connector to
 * reach the sign-in endpoints enables nOAuth-style account takeover, where a
 * multi-tenant IdP asserting an attacker-controlled, unverified email mints a
 * session for the matching existing user. SSO uses a separate `/sign-in/sso`
 * endpoint and is unaffected by this list.
 */
export const SIGN_IN_PROVIDER_IDS = ['google', 'github', 'microsoft'] as const

const signInProviderIdSet: ReadonlySet<string> = new Set(SIGN_IN_PROVIDER_IDS)

/**
 * Returns true when `providerId` is a first-party login provider allowed to sign
 * in. Used to reject integration connectors at the sign-in endpoints so they can
 * only ever be connected through the authenticated link flow.
 */
export function isSignInProviderAllowed(providerId: unknown): boolean {
  return typeof providerId === 'string' && signInProviderIdSet.has(providerId)
}

/**
 * Resolves the provider identifier the sign-in handler will actually act on for a
 * given auth path. Better Auth reads `provider` on `/sign-in/social` and
 * `providerId` on `/sign-in/oauth2`, so the allowlist guard must read the same
 * field the handler uses. Reading the wrong field would let a request pass the
 * guard with an allowed value in one field while the handler starts OAuth for a
 * blocked value in the other, reopening connector sign-in.
 */
export function getRequestedSignInProviderId(
  path: string,
  body: { provider?: unknown; providerId?: unknown } | null | undefined
): unknown {
  if (path === '/sign-in/social') return body?.provider
  if (path === '/sign-in/oauth2') return body?.providerId
  return undefined
}

/**
 * A social provider config, narrowed to the Better Auth options that turn off
 * account creation. The index signature carries the rest of the config
 * (`clientId`, `scope`, …) untyped — only the two gate keys matter here, and
 * typing them catches a rename in a Better Auth upgrade.
 */
interface RegistrationGate {
  disableSignUp?: boolean
  disableIdTokenSignIn?: boolean
  [option: string]: unknown
}

/**
 * Stamps a closed `REGISTRATION_MODE` (`closed`, `closed-no-email`) onto every
 * social provider config.
 *
 * The `/sign-up*` gate cannot see OAuth account creation, which happens on
 * `/sign-in/social` and its callback — without this, a registration-disabled
 * deployment still mints accounts for any unknown Google/GitHub/Microsoft
 * identity. Stamping the whole map rather than each provider literal means a
 * provider added later inherits the gate instead of silently reopening the
 * hole; that is the entire point of doing this here rather than inline.
 *
 * Both keys are required because Better Auth resolves the gate differently per
 * entrance. The redirect callback reads `provider.options.disableSignUp`, but
 * the id-token branch of `/sign-in/social` reads a **top-level**
 * `provider.disableSignUp` that is never hoisted from config, so `disableSignUp`
 * alone leaves that entrance open. `disableIdTokenSignIn` closes it by failing
 * `verifyIdToken` before any user lookup. Sim only ever uses the redirect flow,
 * so disabling the id-token path costs nothing today.
 *
 * Existing users are unaffected on both paths — the gate only rejects when no
 * account matches the verified identity.
 *
 * Returns the map untouched when the flag is off, so a registration-enabled
 * deployment hands Better Auth the exact object it had before. Better Auth also
 * accepts a lazily-evaluated (function) provider config, which this could not
 * stamp — spreading a function drops its credentials — but {@link
 * RegistrationGate}'s index signature makes that a compile error, so it cannot
 * reach here ungated.
 */
export function applyRegistrationGate<T extends Record<string, RegistrationGate>>(
  providers: T,
  registrationDisabled: boolean
): T {
  if (!registrationDisabled) return providers

  const gated: Record<string, RegistrationGate> = {}
  for (const [id, config] of Object.entries(providers)) {
    gated[id] = { ...config, disableSignUp: true, disableIdTokenSignIn: true }
  }
  /** The spread widens past what TypeScript can prove; the keys are unchanged. */
  return gated as T
}

/**
 * How a sign-in refused by an organization's single sign-on requirement identifies itself. Here
 * rather than beside the policy so the sign-in and verification screens can recognize the refusal
 * without pulling the policy module — and its database dependencies — into the browser bundle.
 */
export const SSO_REQUIRED_ERROR_CODE = 'SSO_REQUIRED'

export const SSO_REQUIRED_MESSAGE =
  'Your organization requires single sign-on. Sign in through your identity provider.'

/**
 * How a session refused for skipping two-factor authentication identifies itself. Here rather than
 * beside the guard so the sign-in screens can recognize it without the guard's server modules.
 */
export const TWO_FACTOR_REQUIRED_ERROR_CODE = 'TWO_FACTOR_REQUIRED'

export const TWO_FACTOR_REQUIRED_MESSAGE =
  'This account uses two-factor authentication. Sign in again to enter your code.'

/** A session refused because the member's organization requires two-factor they have not set up. */
export const TWO_FACTOR_SETUP_REQUIRED_ERROR_CODE = 'TWO_FACTOR_SETUP_REQUIRED'

export const TWO_FACTOR_SETUP_REQUIRED_MESSAGE =
  'Your organization requires two-factor authentication. Sign in again to set it up.'

/** Turning two-factor off, refused because the member's organization requires it. */
export const TWO_FACTOR_REQUIRED_BY_ORGANIZATION_ERROR_CODE = 'TWO_FACTOR_REQUIRED_BY_ORGANIZATION'

export const TWO_FACTOR_REQUIRED_BY_ORGANIZATION_MESSAGE =
  'Your organization requires two-factor authentication.'

/** A backup code offered before a required enrollment proved the authenticator app. */
export const TWO_FACTOR_SETUP_INCOMPLETE_ERROR_CODE = 'TWO_FACTOR_SETUP_INCOMPLETE'

/** Where a sign-in that needs a second factor continues, in the browser. */
export const TWO_FACTOR_PAGE_PATH = '/two-factor'

/** The issuer authenticator apps show beside the account. */
export const TWO_FACTOR_ISSUER = 'Sim'

/**
 * How an SSO sign-in refused before any session exists identifies itself in the callback's error
 * redirect, which the SSO sign-in page explains.
 */
export const SSO_PROVISIONING_FAILED_ERROR_CODE = 'sso_provisioning_failed'

/**
 * How a sign-up or sign-in refused by the deployment's blocked or allowed email lists identifies
 * itself, so the pages a provider redirects back to can explain the refusal.
 */
export const ACCESS_RESTRICTED_ERROR_CODE = 'ACCESS_RESTRICTED'

export const ACCESS_RESTRICTED_MESSAGE = 'Access restricted. Please contact your administrator.'

/**
 * How a sign-in refused because its provider did not confirm the email identifies itself. The same
 * whether or not the address is on the allowlist, since the person has not shown it is theirs.
 */
export const EMAIL_UNCONFIRMED_ERROR_CODE = 'EMAIL_UNCONFIRMED'

export const EMAIL_UNCONFIRMED_MESSAGE =
  'Your sign-in provider didn’t confirm that this email address is yours. Sign in another way, or contact your administrator.'

/**
 * Whether a provider callback's `error` param is the refusal with this code and message. Better
 * Auth 1.6 redirects a refused session with the code and a refused account creation with the
 * message, whose spaces the social and SAML callbacks turn into underscores and the OIDC callback
 * keeps.
 */
function isRefusalRedirect(error: string, code: string, message: string): boolean {
  return error === code || error.replaceAll('_', ' ') === message
}

export function isAccessRestrictedRedirect(error: string): boolean {
  return isRefusalRedirect(error, ACCESS_RESTRICTED_ERROR_CODE, ACCESS_RESTRICTED_MESSAGE)
}

export function isEmailUnconfirmedRedirect(error: string): boolean {
  return isRefusalRedirect(error, EMAIL_UNCONFIRMED_ERROR_CODE, EMAIL_UNCONFIRMED_MESSAGE)
}

/**
 * How an account creation refused for a disposable email domain identifies itself, so the OAuth
 * error page can name the way forward instead of telling the person to try again.
 */
export const DISPOSABLE_EMAIL_ERROR_CODE = 'DISPOSABLE_EMAIL'

export const DISPOSABLE_EMAIL_MESSAGE =
  'Sign-ups from temporary email addresses aren’t supported. Use an account with a permanent email address.'
