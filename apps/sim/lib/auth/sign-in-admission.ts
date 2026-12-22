import { createLogger } from '@sim/logger'
import { hmacSha256Base64 } from '@sim/security/hmac'
import { normalizeEmail } from '@sim/utils/string'
import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthMiddleware, getOAuthState, isAPIError } from 'better-auth/api'
import {
  type AccessControlConfig,
  getAccessControlConfig,
  hasLoginAllowlist,
  isEmailAdmittedByAccessControl,
  isEmailBlockedByAccessControl,
} from '@/lib/auth/access-control'
import {
  ACCESS_RESTRICTED_ERROR_CODE,
  ACCESS_RESTRICTED_MESSAGE,
  EMAIL_UNCONFIRMED_ERROR_CODE,
  EMAIL_UNCONFIRMED_MESSAGE,
  getRequestedSignInProviderId,
} from '@/lib/auth/constants'
import { canVerifyEmailWithCode } from '@/lib/auth/email-verification-route'
import { rememberSignInProof } from '@/lib/auth/first-verification'
import { isSsoCallbackPath } from '@/lib/auth/sso/callback-provider'
import { continuesEarlierSignIn } from '@/lib/auth/two-factor/guard'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { isMicrosoftSignInLimitedToOwnTenant } from '@/lib/credentials/microsoft-endpoints'
import { buildVerifyEmailPath, DEFAULT_POST_AUTH_ROUTE } from '@/app/(auth)/auth-redirect'

const logger = createLogger('SignInAdmission')

const SOCIAL_CALLBACK_PATH = '/callback/:id'

/**
 * Endpoints that may act on an unverified email the allowlist names. Password sign-in sends a code
 * first wherever one can be sent, so reaching here means nothing on this deployment can verify the
 * account. An administrator or a directory creates accounts for other people, without a session.
 */
const UNVERIFIED_EMAIL_PATHS = new Set(['/sign-in/email', '/sign-up/email', '/admin/create-user'])

/** The parts of a Better Auth endpoint context that say how someone is signing in. */
export interface SignInContext {
  path?: string
  params?: { id?: string }
  body?: unknown
  /** The request's auth context, which its database and after hooks share. */
  context?: object
}

interface SignInAccount {
  /** Absent while the account is being created. */
  id?: string
  email: string
  emailVerified: boolean
}

type Admission = 'admitted' | 'restricted' | 'verify_first' | 'unconfirmed'

/**
 * Whether the login allowlist may admit an email before it is verified. An endpoint added later
 * needs a verified email until it is considered here. An SSO sign-in is verified right after its
 * session is created, against the provider's own domain, or the session is deleted.
 */
function mayBeUnverified(context: SignInContext | null): boolean {
  const path = context?.path
  if (!path || continuesEarlierSignIn(path) || isSsoCallbackPath(path)) return true
  if (UNVERIFIED_EMAIL_PATHS.has(path)) return true
  return (
    !canVerifyEmailWithCode() &&
    signInProviderId(context) === 'microsoft' &&
    isMicrosoftSignInLimitedToOwnTenant()
  )
}

function signInProviderId(context: SignInContext | null): unknown {
  if (context?.path === SOCIAL_CALLBACK_PATH) return context.params?.id
  return getRequestedSignInProviderId(
    context?.path ?? '',
    context?.body as Parameters<typeof getRequestedSignInProviderId>[1]
  )
}

/**
 * Decided before the allowlist is consulted when the email still has to be verified, so the answer
 * is the same whether or not the address is on it.
 */
function decide(
  account: SignInAccount,
  context: SignInContext | null,
  config: AccessControlConfig
): Admission {
  if (isEmailBlockedByAccessControl(account.email, config)) return 'restricted'
  if (!hasLoginAllowlist(config)) return 'admitted'
  if (!account.emailVerified && !mayBeUnverified(context)) {
    const canContinueAtVerifyPage = context?.path === SOCIAL_CALLBACK_PATH
    return canContinueAtVerifyPage && canVerifyEmailWithCode() ? 'verify_first' : 'unconfirmed'
  }
  return isEmailAdmittedByAccessControl(account.email, config) ? 'admitted' : 'restricted'
}

/** Accounts whose sign-in continues at the verify page, by the request that was refused. */
const verifyFirst = new WeakMap<object, SignInAccount>()

function refuse(
  admission: Exclude<Admission, 'admitted'>,
  account: SignInAccount,
  context: SignInContext | null
): never {
  if (admission === 'restricted') {
    if (account.id) {
      logger.warn('Blocking session creation for an account access control does not admit', {
        userId: account.id,
      })
    }
    throw new APIError('FORBIDDEN', {
      code: ACCESS_RESTRICTED_ERROR_CODE,
      message: ACCESS_RESTRICTED_MESSAGE,
    })
  }
  if (admission === 'verify_first' && context?.context) {
    verifyFirst.set(context.context, account)
  } else {
    logger.warn(
      'Refused a sign-in because its provider did not confirm the email. For Microsoft, set MICROSOFT_TENANT_ID or add the xms_edov claim; for any provider, turn on email verification',
      { providerId: signInProviderId(context) }
    )
  }
  throw new APIError('FORBIDDEN', {
    code: EMAIL_UNCONFIRMED_ERROR_CODE,
    message: EMAIL_UNCONFIRMED_MESSAGE,
  })
}

/**
 * Refuses creating an account access control does not admit. An allowlisted account that must
 * verify its email first is created, because a code can only be entered for an account that exists.
 */
export function assertAccountCreationAdmitted(
  account: SignInAccount,
  context: SignInContext | null,
  config: AccessControlConfig
): void {
  const admission = decide(account, context, config)
  if (admission === 'admitted') return
  if (admission === 'verify_first' && isEmailAdmittedByAccessControl(account.email, config)) return
  refuse(admission, account, context)
}

/**
 * Whether an account just created under an allowlist has no session until it enters a code, so
 * nothing on the deployment may treat it as a person who signed in.
 */
export function awaitsVerification(
  account: SignInAccount,
  context: SignInContext | null,
  config: AccessControlConfig
): boolean {
  if (account.emailVerified || !hasLoginAllowlist(config)) return false
  if (context?.path === '/sign-up/email') return canVerifyEmailWithCode()
  return decide(account, context, config) === 'verify_first'
}

/** Refuses a session for an account access control does not admit, however it is signing in. */
export function assertSessionAdmitted(
  account: SignInAccount,
  context: SignInContext | null,
  config: AccessControlConfig
): void {
  const admission = decide(account, context, config)
  if (admission !== 'admitted') refuse(admission, account, context)
}

/**
 * A user id for an address the allowlist refuses, which has no account. The browser can read the id
 * in its proof, so this one looks like a real id and, like one, is the same at every sign-in.
 */
function standInUserId(email: string, secret: string): string {
  const digest = ['a', 'b']
    .map((part) => hmacSha256Base64(`refused-sign-in:${part}:${normalizeEmail(email)}`, secret))
    .join('')
  return digest.replace(/[^a-zA-Z0-9]/g, '').slice(0, 32)
}

/**
 * Finishes the answers to people who still have to verify their email.
 *
 * A provider sign-in continues at the verify page, which sends the code and then goes on to where
 * the sign-in was headed. The browser keeps a proof of the provider, so verifying keeps that way in.
 * It runs after the refusal, because Better Auth answers a refused account
 * and a refused session differently. A code whose tries are used up is answered like any other
 * wrong code, because only an address with an account can run out of them.
 */
export function signInAdmissionPlugin() {
  return {
    id: 'sim-sign-in-admission',
    hooks: {
      after: [
        {
          matcher: (context) => context.path === SOCIAL_CALLBACK_PATH,
          handler: createAuthMiddleware(async (ctx) => {
            const account = verifyFirst.get(ctx.context)
            const providerId = ctx.params?.id
            if (!account || !providerId) return
            const userId = account.id ?? standInUserId(account.email, ctx.context.secret)
            await rememberSignInProof(ctx, userId, providerId)
            const destination = (await getOAuthState())?.callbackURL ?? DEFAULT_POST_AUTH_ROUTE
            throw ctx.redirect(
              `${getBaseUrl()}${buildVerifyEmailPath(destination, { email: account.email })}`
            )
          }),
        },
        {
          matcher: (context) => context.path === '/email-otp/verify-email',
          handler: createAuthMiddleware(async (ctx) => {
            const { returned } = ctx.context
            if (!isAPIError(returned) || returned.body?.code !== 'TOO_MANY_ATTEMPTS') return
            if (!hasLoginAllowlist(await getAccessControlConfig())) return
            /** A `Response`, because an error thrown here would keep the original status. */
            return Response.json({ message: 'Invalid OTP', code: 'INVALID_OTP' }, { status: 400 })
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}
