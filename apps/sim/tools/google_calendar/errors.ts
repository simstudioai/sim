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

const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded'])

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

/**
 * Google's error message, followed by a short explanation when the failure matches a
 * Calendar rule users commonly hit: an expired sync token, an `updatedMin` that is too old, or a
 * change Gmail-created events don't allow. Google's own message is always kept.
 */
export function explainGoogleCalendarError(errorInfo?: GoogleCalendarErrorInfo): string {
  const { message, reasons } = readGoogleError(errorInfo?.data)
  const base = baseMessage(errorInfo, message)

  if (reasons.includes('fullSyncRequired')) return withHint(base, SYNC_TOKEN_EXPIRED_HINT)
  if (reasons.includes('updatedMinTooLongAgo')) return withHint(base, UPDATED_MIN_TOO_OLD_HINT)
  if (errorInfo?.status === 410 && /sync token/i.test(base)) {
    return withHint(base, SYNC_TOKEN_EXPIRED_HINT)
  }
  const status = errorInfo?.status
  if ((status === 400 || status === 403) && /gmail/i.test(base)) {
    return withHint(base, FROM_GMAIL_HINT)
  }
  return base
}

/**
 * For deleting a calendar or changing its sharing: Google's message, plus the single-data-owner
 * rule when Google refused the change.
 */
export function explainGoogleCalendarOwnerError(errorInfo?: GoogleCalendarErrorInfo): string {
  const base = explainGoogleCalendarError(errorInfo)
  const { reasons } = readGoogleError(errorInfo?.data)
  const status = errorInfo?.status
  const limited = reasons.some((reason) => RATE_LIMIT_REASONS.has(reason))
  const refused =
    !limited && (status === 403 || ((status === 400 || status === 409) && /owner/i.test(base)))
  return refused ? withHint(base, DATA_OWNER_HINT) : base
}
