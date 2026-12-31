import { toNextJsHandler } from 'better-auth/next-js'
import { type NextRequest, NextResponse } from 'next/server'
import { sharedCredentialGroupOAuthCallbackContract } from '@/lib/api/contracts/credential-groups'
import { parseRequest } from '@/lib/api/server'
import { auth } from '@/lib/auth'
import { createAnonymousSession, ensureAnonymousUserExists } from '@/lib/auth/anonymous'
import { isAuthDisabled } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { isCredentialGroupOAuthState } from '@/lib/credential-groups/oauth-state'
import { getCredentialGroupStandardOAuthProviderFromProviderId } from '@/lib/credential-groups/providers'
import { enforcePublicCredentialGroupIpRateLimit } from '@/lib/credential-groups/rate-limit'
import { handleCredentialGroupOAuthCallback } from '@/app/api/credential-groups/oauth-callback'

export const dynamic = 'force-dynamic'

const { GET: betterAuthGET, POST: betterAuthPOST } = toNextJsHandler(auth.handler)

/**
 * The only library endpoints Sim serves, as paths under `/api/auth/`; a trailing `/*` matches what
 * follows it. Everything else is a 404, because an upgrade can mount more endpoints and several
 * existing ones are unsafe to serve:
 * - `get-access-token` and `refresh-token` return a connected account's stored OAuth tokens.
 * - `sso/update-provider` lets a provider owner map `emailVerified` and claim another person's
 *   account; `/api/auth/sso/register` owns provider configuration.
 * - `oauth2/create-client` and `oauth2/update-consent` need only a session, so a user could register
 *   a phishing client or widen a grant past what was consented to.
 * - Organization changes and password-reset mail have application routes that own their rules.
 *
 * Add a path when a page, app or provider starts calling it. Server code calls `auth.api` directly
 * and needs no entry.
 */
const SERVED_ENDPOINTS = {
  GET: [
    'get-session',
    'list-accounts',
    'callback/*',
    'oauth2/callback/*',
    'sso/callback/*',
    'sso/saml2/*',
    /** The link in a password-reset email. */
    'reset-password/*',
    /** Where the library sends a broken reset link; it redirects to `/oauth-error`. */
    'error',
    'organization/list',
    'organization/get-full-organization',
    'admin/get-user',
    'admin/list-users',
    'subscription/list',
    /** Where Stripe Checkout returns the browser. */
    'subscription/success',
  ],
  POST: [
    'sign-up/email',
    'sign-in/email',
    'sign-in/social',
    'sign-in/sso',
    'sign-out',
    'callback/*',
    'sso/saml2/*',
    'email-otp/send-verification-otp',
    'email-otp/verify-email',
    /** Redeems the desktop app's sign-in handoff. */
    'one-time-token/verify',
    'two-factor/setup',
    'two-factor/enable',
    'two-factor/disable',
    'two-factor/generate-backup-codes',
    'two-factor/verify-totp',
    'two-factor/verify-backup-code',
    'oauth2/link',
    'oauth2/consent',
    'oauth2/public-client-prelogin',
    'organization/set-active',
    'admin/create-user',
    'admin/set-role',
    'admin/ban-user',
    'admin/unban-user',
    'admin/impersonate-user',
    'admin/stop-impersonating',
    'admin/reset-two-factor',
    'subscription/upgrade',
    'subscription/cancel',
    'subscription/restore',
    'stripe/webhook',
  ],
} as const

function isServedEndpoint(method: keyof typeof SERVED_ENDPOINTS, path: string): boolean {
  return SERVED_ENDPOINTS[method].some((endpoint) =>
    endpoint.endsWith('/*') ? path.startsWith(endpoint.slice(0, -1)) : path === endpoint
  )
}

function notFoundResponse(): NextResponse {
  return NextResponse.json(
    { error: 'Not found' },
    { status: 404, headers: { 'Cache-Control': 'no-store' } }
  )
}

/** The one OTP purpose a Sim surface sends: the resend button on `/verify`. */
const ALLOWED_VERIFICATION_OTP_TYPE = 'email-verification'
const VERIFICATION_OTP_SENDER_PATH = 'email-otp/send-verification-otp'

/**
 * The OTP `type` comes from the request body, and `forget-password` sends reset mail past the
 * per-recipient budget and audit record `/api/auth/forget-password` owns. An unreadable body is
 * refused.
 */
async function isBlockedVerificationOtpSend(request: NextRequest, path: string): Promise<boolean> {
  if (path !== VERIFICATION_OTP_SENDER_PATH) return false
  // boundary-raw-json: the plugin owns this endpoint's schema; the guard reads one field to decide whether to forward the request at all
  const body = await request
    .clone()
    .json()
    .catch(() => null)
  return (body as { type?: unknown } | null)?.type !== ALLOWED_VERIFICATION_OTP_TYPE
}

const OAUTH_CALLBACK_PATH_PREFIX = 'oauth2/callback/'

function getAuthPath(request: NextRequest): string {
  const pathname = request.nextUrl?.pathname ?? new URL(request.url).pathname
  return pathname.replace('/api/auth/', '')
}

function getCredentialGroupCallbackProviderId(request: NextRequest, path: string): string | null {
  const state = request.nextUrl.searchParams.get('state')
  if (
    !state ||
    !isCredentialGroupOAuthState(state) ||
    !path.startsWith(OAUTH_CALLBACK_PATH_PREFIX)
  ) {
    return null
  }
  const providerId = path.slice(OAUTH_CALLBACK_PATH_PREFIX.length)
  return providerId && !providerId.includes('/') ? providerId : null
}

export const GET = withRouteHandler(async (request: NextRequest) => {
  const path = getAuthPath(request)
  if (!isServedEndpoint('GET', path)) return notFoundResponse()

  const credentialGroupProviderId = getCredentialGroupCallbackProviderId(request, path)

  if (credentialGroupProviderId) {
    const limited = await enforcePublicCredentialGroupIpRateLimit(request, 'oauth-callback')
    const parsed = await parseRequest(sharedCredentialGroupOAuthCallbackContract, request, {
      params: Promise.resolve({ providerId: credentialGroupProviderId }),
    })
    if (!parsed.success) return limited ?? parsed.response

    let provider
    try {
      provider = getCredentialGroupStandardOAuthProviderFromProviderId(
        parsed.data.params.providerId
      )
    } catch {
      return NextResponse.json(
        { error: 'Unsupported managed OAuth provider.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }
    return handleCredentialGroupOAuthCallback({
      request,
      provider,
      query: parsed.data.query,
      limited,
    })
  }

  if (path === 'get-session' && isAuthDisabled) {
    await ensureAnonymousUserExists()
    return NextResponse.json(createAnonymousSession())
  }

  return betterAuthGET(request)
})

export const POST = withRouteHandler(async (request: NextRequest) => {
  const path = getAuthPath(request)
  if (!isServedEndpoint('POST', path) || (await isBlockedVerificationOtpSend(request, path))) {
    return notFoundResponse()
  }

  return betterAuthPOST(request)
})
