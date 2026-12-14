import { sha256Hex } from '@sim/security/hash'
import { normalizeEmail } from '@sim/utils/string'
import { APIError } from 'better-auth/api'
import { RateLimiter, type TokenBucketConfig } from '@/lib/core/rate-limiter'

/** Six failed passwords lock an address until 15 minutes after the first one. */
const FAILED_SIGN_IN_LIMIT: TokenBucketConfig = {
  maxTokens: 6,
  refillRate: 6,
  refillIntervalMs: 15 * 60_000,
}

const rateLimiter = new RateLimiter()

function failedSignInKey(email: string): string {
  return `failed-sign-in:${sha256Hex(normalizeEmail(email))}`
}

/**
 * Counts a password sign-in as failed before its password is checked, so guesses sent at once
 * cannot outrun the count; {@link clearFailedSignIns} takes it back on success. Addresses without
 * an account lock the same way, so a lockout does not reveal which exist.
 */
export async function assertSignInNotLocked(email: string): Promise<void> {
  const { allowed, resetAt } = await rateLimiter.checkRateLimitDirect(
    failedSignInKey(email),
    FAILED_SIGN_IN_LIMIT
  )
  if (allowed) return
  const seconds = Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))
  const minutes = Math.ceil(seconds / 60)
  throw new APIError(
    'TOO_MANY_REQUESTS',
    {
      code: 'TOO_MANY_FAILED_SIGN_INS',
      message: `Too many failed sign-in attempts. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}, or reset your password.`,
    },
    { 'Retry-After': String(seconds) }
  )
}

/** Forgets an address's failed sign-ins, once its owner has signed in or reset the password. */
export async function clearFailedSignIns(email: string): Promise<void> {
  await rateLimiter.resetRateLimitDirect(failedSignInKey(email))
}
