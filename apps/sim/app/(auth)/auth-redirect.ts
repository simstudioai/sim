import { APP_ENTRY_PATH } from '@/lib/navigation/paths'

/**
 * Where the user goes once authentication finishes, carried across the login →
 * signup → verify hops. Written only after `validateCallbackUrl` accepts it, and
 * re-validated on read.
 */
export const POST_AUTH_REDIRECT_STORAGE_KEY = 'postAuthRedirectUrl'

/** Route the verify hop lives at, entered only from signup. */
export const VERIFY_FROM_SIGNUP_ROUTE = '/verify?fromSignup=true'

/**
 * The verify page for someone whose email is still unverified. Nothing sent them a code on the way
 * here, so the page sends one as it opens, then returns to `redirectAfter`. It verifies the
 * signed-in account's email, or `email` when a sign-in is waiting for it and there is no session.
 */
export function buildVerifyEmailPath(
  redirectAfter: string,
  { skippable = false, email }: { skippable?: boolean; email?: string } = {}
): string {
  return `/verify?${new URLSearchParams({
    sendCode: 'true',
    redirectAfter,
    ...(skippable ? { skippable: 'true' } : {}),
    ...(email ? { email } : {}),
  })}`
}

/**
 * Default post-auth destination when no callback URL was carried in: the app
 * entry, which resolves to the viewer's organization or their workspaces.
 */
export const DEFAULT_POST_AUTH_ROUTE = APP_ENTRY_PATH

/**
 * Where a successful email signup goes next.
 * - `verify`: the verification hop, which owns the post-auth redirect from there
 * - `redirect`: the validated callback URL the visitor arrived with
 * - `entry`: the default destination, {@link DEFAULT_POST_AUTH_ROUTE}
 */
export type PostSignupDestination =
  { kind: 'verify' } | { kind: 'redirect'; url: string } | { kind: 'entry' }

interface PostSignupDestinationParams {
  /** The server-derived effective flag — verification enabled AND deliverable. */
  emailVerificationEnabled: boolean
  /** Callback URL that already passed `validateCallbackUrl`, or `''`. */
  redirectUrl: string
}

/**
 * `/verify` is a destination only when the deployment can actually deliver the
 * code. A deployment with no mail provider would otherwise strand every new
 * account on a screen no email can ever satisfy, so signup continues straight
 * to the normal post-auth destination instead.
 */
export function resolvePostSignupDestination({
  emailVerificationEnabled,
  redirectUrl,
}: PostSignupDestinationParams): PostSignupDestination {
  if (emailVerificationEnabled) return { kind: 'verify' }
  return redirectUrl ? { kind: 'redirect', url: redirectUrl } : { kind: 'entry' }
}

/** The raw redirect-carrying params, as read from a URL on client or server. */
interface AuthRedirectParams {
  redirect: string | null
  callbackUrl: string | null
  inviteFlow: string | null
}

/**
 * The post-auth destination a visitor arrived with, and whether they are mid
 * invitation.
 *
 * `redirect` wins over `callbackUrl` — both spellings are in circulation. The
 * invite flow is inferred from the destination as well as the explicit flag, so
 * a link that lost `invite_flow` still reads as an invitation.
 *
 * Shared so the signup form and the registration-disabled page cannot drift on
 * which param wins; both feed the result to {@link buildAuthCrossLink}. The
 * caller validates — this function does not, so that a client can log the
 * rejection it already reports.
 */
export function resolveAuthRedirect({ redirect, callbackUrl, inviteFlow }: AuthRedirectParams): {
  rawCallbackUrl: string
  isInviteFlow: boolean
} {
  const rawCallbackUrl = redirect || callbackUrl || ''
  return {
    rawCallbackUrl,
    isInviteFlow: inviteFlow === 'true' || rawCallbackUrl.startsWith('/invite/'),
  }
}

/**
 * OAuth reauthentication must reach the form even when an older session cookie exists.
 * Only an OAuth client's request qualifies: a workspace connect link on the same path
 * needs no fresh sign-in, so a signed-in user continues to the app instead.
 */
export function isOAuthAuthorizationCallback(callbackUrl: string, origin: string): boolean {
  if (!callbackUrl) return false
  try {
    const callback = new URL(callbackUrl, origin)
    return (
      callback.origin === origin &&
      callback.pathname === '/api/auth/oauth2/authorize' &&
      callback.searchParams.has('client_id')
    )
  } catch {
    return false
  }
}

/**
 * Whether sign-in continues into a Credential Group connect or enrollment page, written either as
 * a path or as an absolute URL on this origin.
 */
export function isCredentialGroupConnectCallback(callbackUrl: string, origin: string): boolean {
  if (!callbackUrl) return false
  try {
    const callback = new URL(callbackUrl, origin)
    return callback.origin === origin && callback.pathname.startsWith('/credential-groups/')
  } catch {
    return false
  }
}

interface AuthCrossLinkParams {
  /** Validated post-auth destination to carry over, or null to drop it. */
  callbackUrl: string | null
  isInviteFlow: boolean
  /** Marks the visitor as new so the invite page leads with account creation. */
  isNewUser?: boolean
}

/**
 * Builds the login ⇄ signup cross-link, preserving the post-auth destination so
 * a visitor who signs up instead of signing in still lands where they were
 * headed. `URLSearchParams` does the encoding — a destination that carries its
 * own query string (`/cli/auth?callback=…&state=…`) must survive intact.
 */
export function buildAuthCrossLink(
  path: '/login' | '/signup',
  { callbackUrl, isInviteFlow, isNewUser = false }: AuthCrossLinkParams
): string {
  const params = new URLSearchParams()
  if (isInviteFlow) params.set('invite_flow', 'true')
  if (callbackUrl) params.set('callbackUrl', callbackUrl)
  if (isNewUser) params.set('new', 'true')

  const query = params.toString()
  return query ? `${path}?${query}` : path
}
