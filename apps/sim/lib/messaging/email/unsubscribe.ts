import { db } from '@sim/db'
import { settings, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { sha256Hex } from '@sim/security/hash'
import { hmacSha256Hex } from '@sim/security/hmac'
import { generateRandomHex } from '@sim/utils/random'
import { eq } from 'drizzle-orm'
import { env } from '@/lib/core/config/env'
import type { EmailType } from '@/lib/messaging/email/mailer'

const logger = createLogger('Unsubscribe')

export interface EmailPreferences {
  unsubscribeAll?: boolean
  unsubscribeMarketing?: boolean
  unsubscribeUpdates?: boolean
  unsubscribeNotifications?: boolean
}

/** How long an unsubscribe link works after it is sent: at least the 30 days CAN-SPAM requires. */
const UNSUBSCRIBE_LINK_LIFETIME_MS = 60 * 24 * 60 * 60 * 1000

/** Tolerated clock difference between the server that mailed a link and the one verifying it. */
const CLOCK_SKEW_MS = 5 * 60 * 1000

/**
 * Links mailed before issue times existed carry no date, so they all stop working at this one
 * cutoff, whenever they were sent.
 */
const UNDATED_LINKS_EXPIRE_AT = Date.parse('2027-03-01T00:00:00Z')

const TOKEN_VERSION = 'v2'

type UnsubscribeTokenCheck =
  | { valid: true; emailType: string }
  | { valid: false; reason: 'invalid' | 'expired' }

const INVALID: UnsubscribeTokenCheck = { valid: false, reason: 'invalid' }
const EXPIRED: UnsubscribeTokenCheck = { valid: false, reason: 'expired' }

function signUnsubscribeLink(email: string, emailType: string, issuedAt: string, nonce: string) {
  return hmacSha256Hex(
    `unsubscribe:${TOKEN_VERSION}:${email}:${emailType}:${issuedAt}:${nonce}`,
    env.BETTER_AUTH_SECRET
  )
}

/**
 * Mints the token for an unsubscribe link: `v2:<issued at, unix seconds>:<email type>:<nonce>:<mac>`.
 * The MAC binds the address, the email type and the issue time, so the link opts only that address
 * out and stops working {@link UNSUBSCRIBE_LINK_LIFETIME_MS} after it was sent.
 */
export function generateUnsubscribeToken(
  email: string,
  emailType = 'marketing',
  issuedAtMs = Date.now()
): string {
  const issuedAt = String(Math.floor(issuedAtMs / 1000))
  const nonce = generateRandomHex(32)
  const mac = signUnsubscribeLink(email, emailType, issuedAt, nonce)
  return `${TOKEN_VERSION}:${issuedAt}:${emailType}:${nonce}:${mac}`
}

/** Checks a link minted before issue times existed: `salt:hash` (marketing) or `salt:hash:type`. */
function verifyUndatedToken(email: string, parts: string[], now: number): UnsubscribeTokenCheck {
  const [salt, expectedHash, emailType] = parts
  const hash =
    parts.length === 2
      ? sha256Hex(`${email}:${salt}:${env.BETTER_AUTH_SECRET}`)
      : sha256Hex(`${email}:${salt}:${emailType}:${env.BETTER_AUTH_SECRET}`)
  if (!safeCompare(hash, expectedHash)) return INVALID
  if (now >= UNDATED_LINKS_EXPIRE_AT) return EXPIRED
  return { valid: true, emailType: emailType ?? 'marketing' }
}

/**
 * Verifies an unsubscribe link's token for `email` and returns the email type it was sent for.
 * A forged or altered token is `invalid`; a genuine one past its lifetime is `expired`.
 */
export function verifyUnsubscribeToken(
  email: string,
  token: string,
  now = Date.now()
): UnsubscribeTokenCheck {
  const parts = token.split(':')
  if (parts.some((part) => !part)) return INVALID
  if (parts[0] !== TOKEN_VERSION) {
    return parts.length === 2 || parts.length === 3
      ? verifyUndatedToken(email, parts, now)
      : INVALID
  }
  if (parts.length !== 5) return INVALID

  const [, issuedAt, emailType, nonce, mac] = parts
  if (!/^\d{1,12}$/.test(issuedAt)) return INVALID
  if (!safeCompare(signUnsubscribeLink(email, emailType, issuedAt, nonce), mac)) return INVALID

  const issuedAtMs = Number(issuedAt) * 1000
  if (issuedAtMs > now + CLOCK_SKEW_MS) return INVALID
  if (now - issuedAtMs >= UNSUBSCRIBE_LINK_LIFETIME_MS) return EXPIRED
  return { valid: true, emailType }
}

/**
 * Check if an email type is transactional
 */
export function isTransactionalEmail(emailType: EmailType): boolean {
  return emailType === ('transactional' as EmailType)
}

/**
 * Get user's email preferences
 */
export async function getEmailPreferences(email: string): Promise<EmailPreferences | null> {
  try {
    const result = await db
      .select({
        emailPreferences: settings.emailPreferences,
      })
      .from(user)
      .leftJoin(settings, eq(settings.userId, user.id))
      .where(eq(user.email, email))
      .limit(1)

    if (!result[0]) return null

    return (result[0].emailPreferences as EmailPreferences) || {}
  } catch (error) {
    logger.error('Error getting email preferences:', error)
    return null
  }
}

/**
 * Update user's email preferences
 */
export async function updateEmailPreferences(
  email: string,
  preferences: EmailPreferences
): Promise<boolean> {
  try {
    const userResult = await db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, email))
      .limit(1)

    if (!userResult[0]) {
      logger.warn('No user for unsubscribe address')
      return false
    }

    const userId = userResult[0].id

    const existingSettings = await db
      .select({ emailPreferences: settings.emailPreferences })
      .from(settings)
      .where(eq(settings.userId, userId))
      .limit(1)

    let currentEmailPreferences = {}
    if (existingSettings[0]) {
      currentEmailPreferences = (existingSettings[0].emailPreferences as EmailPreferences) || {}
    }

    const updatedEmailPreferences = {
      ...currentEmailPreferences,
      ...preferences,
    }

    await db
      .insert(settings)
      .values({
        id: userId,
        userId,
        emailPreferences: updatedEmailPreferences,
      })
      .onConflictDoUpdate({
        target: settings.userId,
        set: {
          emailPreferences: updatedEmailPreferences,
          updatedAt: new Date(),
        },
      })

    logger.info('Updated email preferences', { userId })
    return true
  } catch (error) {
    logger.error('Error updating email preferences:', error)
    return false
  }
}

/** Whether stored email preferences opt out of `emailType`, for callers that already loaded them. */
export function isUnsubscribedFrom(
  preferences: EmailPreferences | null | undefined,
  emailType: 'all' | 'marketing' | 'updates' | 'notifications' = 'all'
): boolean {
  if (!preferences) return false
  if (preferences.unsubscribeAll) return true
  switch (emailType) {
    case 'marketing':
      return preferences.unsubscribeMarketing || false
    case 'updates':
      return preferences.unsubscribeUpdates || false
    case 'notifications':
      return preferences.unsubscribeNotifications || false
    default:
      return false
  }
}

/**
 * Check if user has unsubscribed from a specific email type
 */
export async function isUnsubscribed(
  email: string,
  emailType: 'all' | 'marketing' | 'updates' | 'notifications' = 'all'
): Promise<boolean> {
  try {
    return isUnsubscribedFrom(await getEmailPreferences(email), emailType)
  } catch (error) {
    logger.error('Error checking unsubscribe status:', error)
    return false
  }
}

/**
 * Unsubscribe user from all emails
 */
export async function unsubscribeFromAll(email: string): Promise<boolean> {
  return updateEmailPreferences(email, { unsubscribeAll: true })
}
