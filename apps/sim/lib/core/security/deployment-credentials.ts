import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { normalizeEmail } from '@sim/utils/string'
import {
  type EmailVerificationStep,
  resolveEmailVerificationRoute,
} from '@/lib/auth/email-verification-route'
import type { TokenBucketConfig } from '@/lib/core/rate-limiter'
import { RateLimiter } from '@/lib/core/rate-limiter'
import { recordDeploymentAccessFailure } from '@/lib/core/security/access-failure-audit'
import {
  type DeploymentAuthKind,
  type DeploymentAuthResource,
  isEmailAllowed,
  readDeploymentAuthToken,
} from '@/lib/core/security/deployment'
import { decryptSecret } from '@/lib/core/security/encryption'

const logger = createLogger('DeploymentAuth')

const rateLimiter = new RateLimiter()

/**
 * Throttles unauthenticated password guesses per client IP against a single
 * deployment, mirroring the OTP/SSO IP limits.
 */
const PASSWORD_IP_RATE_LIMIT: TokenBucketConfig = {
  maxTokens: 10,
  refillRate: 10,
  refillIntervalMs: 15 * 60_000,
}

/**
 * Caps guesses against one resource independently of client identity. This is
 * the backstop for distributed attempts and for requests whose proxy chain
 * cannot be resolved safely.
 */
const PASSWORD_RESOURCE_RATE_LIMIT: TokenBucketConfig = {
  maxTokens: 100,
  refillRate: 100,
  refillIntervalMs: 15 * 60_000,
}

function passwordRateLimitResult(
  retryAfterMs: number | undefined,
  fallbackMs: number
): DeploymentAuthResult {
  return {
    authorized: false,
    error: 'Too many attempts. Please try again later.',
    status: 429,
    retryAfterMs: retryAfterMs ?? fallbackMs,
  }
}

export interface DeploymentAuthBody {
  password?: string
  email?: string
  input?: unknown
}

export interface DeploymentAuthResult {
  authorized: boolean
  authenticatedEmail?: string
  /** The signed-in visitor's Sim user, set only by SSO access and only beside `authenticatedEmail`. */
  authenticatedUserId?: string
  error?: string
  status?: number
  retryAfterMs?: number
  /** Set with `auth_required_verified_email`: the address to verify, and how it can be here. */
  emailVerification?: EmailVerificationStep
}

/** The signed-in visitor, as authentication resolved them. */
export interface DeploymentSession {
  userId: string
  email: string | null
  /** The email proves who the visitor is only when this is true. */
  emailVerified: boolean
}

/** Verified session context and raw request credentials; callers obtain session identity from authentication. */
export interface DeploymentCredentialContext {
  method: string
  authToken?: string
  clientIp?: string | null
  session?: DeploymentSession
}

/**
 * Shared password/email/SSO gate for deployed resources. The `cookiePrefix`
 * selects the auth cookie (`${cookiePrefix}_auth_${id}`) and the rate-limit
 * namespace so chat deployments and public file shares share one code path. Both
 * support all four modes: `'public'`, `'password'`, `'email'`, and `'sso'`.
 */
export async function validateDeploymentCredentials(
  requestId: string,
  resource: DeploymentAuthResource,
  request: DeploymentCredentialContext,
  parsedBody: DeploymentAuthBody | null | undefined,
  cookiePrefix: DeploymentAuthKind
): Promise<DeploymentAuthResult> {
  const authType = resource.authType || 'public'

  if (authType === 'public') {
    return { authorized: true }
  }

  if (authType === 'password' || authType === 'email') {
    const authCookie = request.authToken

    if (authCookie) {
      const claims = await readDeploymentAuthToken({ token: authCookie, resource })
      if (claims) return { authorized: true, ...claims }
    }
  }

  if (authType === 'password') {
    if (request.method === 'GET') {
      return { authorized: false, error: 'auth_required_password' }
    }

    try {
      if (!parsedBody) {
        return { authorized: false, error: 'Password is required' }
      }

      const { password, input } = parsedBody

      if (input && !password) {
        return { authorized: false, error: 'auth_required_password' }
      }

      if (!password) {
        return { authorized: false, error: 'Password is required' }
      }

      if (!resource.password) {
        logger.error(`No password set for password-protected ${resource.id}`, { requestId })
        return { authorized: false, error: 'Authentication configuration error' }
      }

      const ip = request.clientIp
      if (ip) {
        const ipRateLimit = await rateLimiter.checkRateLimitDirect(
          `${cookiePrefix}-password:ip:${resource.id}:${ip}`,
          PASSWORD_IP_RATE_LIMIT,
          { failClosed: true }
        )
        if (!ipRateLimit.allowed) {
          logger.warn('Password attempt IP rate limit exceeded', {
            requestId,
            resourceId: resource.id,
            cookiePrefix,
            ip,
          })
          return passwordRateLimitResult(
            ipRateLimit.retryAfterMs,
            PASSWORD_IP_RATE_LIMIT.refillIntervalMs
          )
        }
      }

      const resourceRateLimit = await rateLimiter.checkRateLimitDirect(
        `${cookiePrefix}-password:resource:${resource.id}`,
        PASSWORD_RESOURCE_RATE_LIMIT,
        { failClosed: true }
      )
      if (!resourceRateLimit.allowed) {
        logger.warn('Password attempt resource rate limit exceeded', {
          requestId,
          resourceId: resource.id,
          cookiePrefix,
        })
        return passwordRateLimitResult(
          resourceRateLimit.retryAfterMs,
          PASSWORD_RESOURCE_RATE_LIMIT.refillIntervalMs
        )
      }

      const { decrypted } = await decryptSecret(resource.password)
      if (!safeCompare(password, decrypted)) {
        recordDeploymentAccessFailure(cookiePrefix, resource.id, 'password')
        return { authorized: false, error: 'Invalid password' }
      }

      return { authorized: true }
    } catch (error) {
      logger.error('Error validating password:', error, { requestId })
      return { authorized: false, error: 'Authentication error' }
    }
  }

  if (authType === 'email') {
    if (request.method === 'GET') {
      return { authorized: false, error: 'auth_required_email' }
    }

    try {
      if (!parsedBody) {
        return { authorized: false, error: 'Email is required' }
      }

      const { email, input } = parsedBody

      if (input && !email) {
        return { authorized: false, error: 'auth_required_email' }
      }

      if (!email) {
        return { authorized: false, error: 'Email is required' }
      }

      return { authorized: false, error: 'otp_required' }
    } catch (error) {
      logger.error('Error validating email:', error, { requestId })
      return { authorized: false, error: 'Authentication error' }
    }
  }

  if (authType === 'sso') {
    try {
      if (request.method !== 'GET' && !parsedBody) {
        return { authorized: false, error: 'SSO authentication is required' }
      }

      const { session } = request
      if (!session) {
        return { authorized: false, error: 'auth_required_sso' }
      }

      if (!session.email) {
        return { authorized: false, error: 'SSO session does not contain email' }
      }

      if (!isEmailAllowed(session.email, resource.allowedEmails)) {
        recordDeploymentAccessFailure(cookiePrefix, resource.id, 'sso_identity')
        return { authorized: false, error: 'Your email is not authorized to access this resource' }
      }

      if (session.emailVerified) {
        return {
          authorized: true,
          authenticatedEmail: normalizeEmail(session.email),
          authenticatedUserId: session.userId,
        }
      }

      /**
       * Where nothing can verify an address, requiring it would refuse every visitor, so the
       * allow-list alone decides. The visitor still carries no authenticated identity.
       */
      const route = await resolveEmailVerificationRoute(session.email)
      if (route.kind === 'none') {
        logger.warn('Admitted an unverified email by the allow-list: nothing here can verify it', {
          requestId,
          resourceId: resource.id,
          cookiePrefix,
        })
        return { authorized: true }
      }
      return {
        authorized: false,
        error: 'auth_required_verified_email',
        emailVerification: { email: session.email, route },
      }
    } catch (error) {
      logger.error('Error validating SSO:', error, { requestId })
      return { authorized: false, error: 'SSO authentication error' }
    }
  }

  return { authorized: false, error: 'Unsupported authentication type' }
}
