import { isRecordLike } from '@sim/utils/object'

interface GoogleCalendarErrorInfo {
  status?: number
  statusText?: string
  data?: unknown
}

const SYNC_TOKEN_EXPIRED_HINT =
  'The sync token expired. Run the list again without a sync token for a full sync, then store its new nextSyncToken.'
const UPDATED_MIN_TOO_OLD_HINT =
  'Modified Since is too far in the past. Run a full list without it, then use a recent time or a sync token.'
const FROM_GMAIL_HINT =
  'Events Gmail adds automatically (eventType fromGmail) can only change reminders, color, visibility, show-as, status, attendees, and extended properties; they can be deleted but not moved or given a new organizer.'
const DATA_OWNER_HINT =
  "A secondary calendar has one data owner (the calendar's dataOwner, shown by List Calendars): only that person can delete the calendar, and their sharing rule can't be removed or changed from owner."

const RATE_LIMIT_REASONS = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'quotaExceeded',
  'dailyLimitExceeded',
  'dailyLimitExceededUnreg',
  'limitExceeded',
])

const AUTH_REASONS = new Set(['insufficientPermissions', 'authError'])

const DELETE_REFUSED_REASONS = new Set(['forbidden', 'requiredAccessLevel'])

const OWNER_MESSAGE = /owner/i

const FROM_GMAIL_MESSAGE =
  /fromGmail|(created|added) (automatically )?(from|by) Gmail|Gmail[- ]created/i

const EMAIL_ADDRESS = /\S+@\S+/g

function readGoogleError(data: unknown): { message?: string; reasons: string[] } {
  if (!isRecordLike(data) || !isRecordLike(data.error)) return { reasons: [] }
  const error = data.error
  const message = typeof error.message === 'string' ? error.message.trim() : undefined
  const reasons = Array.isArray(error.errors)
    ? error.errors
        .map((entry: unknown) =>
          isRecordLike(entry) && typeof entry.reason === 'string' ? entry.reason : ''
        )
        .filter(Boolean)
    : []
  return { message: message || undefined, reasons }
}

function baseMessage(errorInfo: GoogleCalendarErrorInfo | undefined, message?: string): string {
  if (message) return message
  const data = errorInfo?.data
  if (typeof data === 'string' && data.trim()) return data.trim().slice(0, 500)
  return errorInfo?.statusText || `Request failed with status ${errorInfo?.status ?? 'unknown'}`
}

function withHint(message: string, hint: string | undefined): string {
  return hint ? `${message} ${hint}` : message
}

interface ParsedCalendarError {
  base: string
  reasons: string[]
}

function parseCalendarError(errorInfo: GoogleCalendarErrorInfo | undefined): ParsedCalendarError {
  const { message, reasons } = readGoogleError(errorInfo?.data)
  return { base: baseMessage(errorInfo, message), reasons }
}

function explainParsed(
  errorInfo: GoogleCalendarErrorInfo | undefined,
  { base, reasons }: ParsedCalendarError
): string {
  if (reasons.includes('fullSyncRequired')) return withHint(base, SYNC_TOKEN_EXPIRED_HINT)
  if (reasons.includes('updatedMinTooLongAgo')) return withHint(base, UPDATED_MIN_TOO_OLD_HINT)
  if (errorInfo?.status === 410 && /sync token/i.test(base)) {
    return withHint(base, SYNC_TOKEN_EXPIRED_HINT)
  }
  const status = errorInfo?.status
  if (
    (status === 400 || status === 403) &&
    FROM_GMAIL_MESSAGE.test(base.replace(EMAIL_ADDRESS, ''))
  ) {
    return withHint(base, FROM_GMAIL_HINT)
  }
  return base
}

/**
 * Google's error message, followed by a short explanation when the failure matches a
 * Calendar rule users commonly hit: an expired sync token, an `updatedMin` that is too old, or a
 * change Gmail-created events don't allow. Google's own message is always kept.
 */
export function explainGoogleCalendarError(errorInfo?: GoogleCalendarErrorInfo): string {
  return explainParsed(errorInfo, parseCalendarError(errorInfo))
}

/**
 * The explained Google error for a failed Calendar response that carries a Google error message,
 * otherwise `fallback`. For tools that call the API directly rather than through the executor.
 */
export async function readGoogleCalendarFailure(
  response: Response,
  fallback: string
): Promise<string> {
  const data: unknown = await response.json().catch(() => null)
  const hasGoogleMessage = isRecordLike(data) && isRecordLike(data.error) && data.error.message
  return hasGoogleMessage ? explainGoogleCalendarError({ status: response.status, data }) : fallback
}

/**
 * Whether Google refused an owner-only change, as opposed to a rate limit or a missing grant:
 * Google's message names the owner, or (on a 403) one of `refusalReasons` was given.
 * Auth failures (401, `insufficientPermissions`, `authError`) and quota reasons never qualify.
 */
function isOwnerRefusal(
  errorInfo: GoogleCalendarErrorInfo | undefined,
  { base, reasons }: ParsedCalendarError,
  refusalReasons?: ReadonlySet<string>
): boolean {
  const status = errorInfo?.status
  if (status !== 400 && status !== 403 && status !== 409) return false
  if (reasons.some((reason) => RATE_LIMIT_REASONS.has(reason) || AUTH_REASONS.has(reason))) {
    return false
  }
  const message = base.replace(EMAIL_ADDRESS, '')
  // A primary calendar can never be deleted, so the data-owner rule is the wrong explanation.
  if (/primary/i.test(message)) return false
  if (OWNER_MESSAGE.test(message)) return true
  return (
    status === 403 && refusalReasons !== undefined && reasons.some((r) => refusalReasons.has(r))
  )
}

/**
 * For deleting a calendar: Google's message, plus the single-data-owner rule when Google refused
 * the delete as forbidden or below the required access level, or named the owner.
 */
export function explainGoogleCalendarDeleteError(errorInfo?: GoogleCalendarErrorInfo): string {
  const parsed = parseCalendarError(errorInfo)
  const explained = explainParsed(errorInfo, parsed)
  return isOwnerRefusal(errorInfo, parsed, DELETE_REFUSED_REASONS)
    ? withHint(explained, DATA_OWNER_HINT)
    : explained
}

/**
 * For changing or removing a calendar's sharing rule: Google's message, plus the single-data-owner
 * rule only when Google's message names the owner.
 */
export function explainGoogleCalendarOwnerError(errorInfo?: GoogleCalendarErrorInfo): string {
  const parsed = parseCalendarError(errorInfo)
  const explained = explainParsed(errorInfo, parsed)
  return isOwnerRefusal(errorInfo, parsed) ? withHint(explained, DATA_OWNER_HINT) : explained
}
