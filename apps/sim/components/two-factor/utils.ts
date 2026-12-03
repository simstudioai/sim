import { isRecordLike } from '@sim/utils/object'
import { TWO_FACTOR_PAGE_PATH } from '@/lib/auth/constants'

/** Digits in an authenticator app code. */
export const TOTP_CODE_LENGTH = 6

/** What a sign-in response says when it needs a second factor before it creates a session. */
interface TwoFactorChallenge {
  /** The person's organization requires two-factor and they have not set it up yet. */
  setupRequired: boolean
}

/** A new authenticator secret and the backup codes minted with it, each shown once. */
export interface TwoFactorEnrollment {
  totpURI: string
  backupCodes: string[]
}

/**
 * Reads the challenge a first-factor sign-in answers with in place of a session, or null when the
 * response signed the person in.
 */
export function readTwoFactorChallenge(data: unknown): TwoFactorChallenge | null {
  if (!isRecordLike(data) || data.twoFactorRedirect !== true) return null
  return { setupRequired: data.twoFactorSetupRequired === true }
}

/** The two-factor page for a challenged sign-in that would otherwise have gone to `destination`. */
export function buildTwoFactorPagePath(destination: string, challenge: TwoFactorChallenge): string {
  const params = new URLSearchParams({ callbackUrl: destination })
  if (challenge.setupRequired) params.set('setup', '1')
  return `${TWO_FACTOR_PAGE_PATH}?${params.toString()}`
}

/** The secret in an `otpauth://` URI, for people who type it into their app instead of scanning. */
export function readTotpSecret(totpURI: string): string {
  try {
    return new URL(totpURI).searchParams.get('secret') ?? ''
  } catch {
    return ''
  }
}

/** Keeps only the digits of an authenticator code, so pasted spaces or dashes still verify. */
export function normalizeTotpCode(value: string): string {
  return value.replace(/\D/g, '').slice(0, TOTP_CODE_LENGTH)
}

/** The Better Auth error code on a failed two-factor request, if it carries one. */
export function readTwoFactorErrorCode(error: unknown): string | null {
  return isRecordLike(error) && typeof error.code === 'string' ? error.code : null
}

/**
 * Codes that mean the pending sign-in is gone and only signing in again helps: the challenge
 * cookie expired, or too many wrong codes used it up.
 */
const EXPIRED_CHALLENGE_CODES = new Set([
  'INVALID_TWO_FACTOR_COOKIE',
  'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE',
])

/** Whether a failed challenge request means the person has to sign in again. */
export function isExpiredTwoFactorChallenge(error: unknown): boolean {
  const code = readTwoFactorErrorCode(error)
  return code !== null && EXPIRED_CHALLENGE_CODES.has(code)
}

const ERROR_MESSAGES: Record<string, string> = {
  INVALID_CODE: 'That code didn’t work. Check it and try again.',
  INVALID_BACKUP_CODE: 'That backup code didn’t work. Check it and try again.',
  INVALID_TWO_FACTOR_COOKIE: 'Your sign-in expired. Sign in again.',
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: 'Too many incorrect codes. Sign in again.',
  ACCOUNT_TEMPORARILY_LOCKED: 'Too many incorrect codes. Try again in a few minutes.',
  TWO_FACTOR_SETUP_INCOMPLETE: 'Finish setting up your authenticator app to continue.',
  TWO_FACTOR_ALREADY_ENABLED: 'Two-factor authentication is already set up. Enter a code.',
  TWO_FACTOR_REQUIRED: 'Your organization requires two-factor authentication.',
  INVALID_PASSWORD: 'Incorrect password.',
  SESSION_NOT_FRESH: 'For your security, sign out and sign back in, then try again.',
}

/** A short, plain message for a failed two-factor request. */
export function describeTwoFactorError(error: unknown, fallback: string): string {
  const code = readTwoFactorErrorCode(error)
  if (code && ERROR_MESSAGES[code]) return ERROR_MESSAGES[code]
  if (isRecordLike(error) && typeof error.message === 'string' && error.message) {
    return error.message
  }
  return fallback
}
