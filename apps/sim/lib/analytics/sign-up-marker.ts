import { readBrowserCookie, writeCookie } from '@/lib/analytics/attribution'

/**
 * Carries the method of a sign-up finished at an identity provider back to the
 * page the browser lands on, where the Google tag can send it. The browser
 * writes `pending` on sign-in pages under measurement consent; the server
 * replaces it with the method only when that sign-in creates an account, so a
 * returning sign-in is never counted.
 */
export const SIGN_UP_MARKER_COOKIE = 'sim_sign_up'

export const SIGN_UP_MARKER_MAX_AGE_SECONDS = 24 * 60 * 60

const PENDING_SIGN_UP = 'pending'

const EXTERNAL_SIGN_UP_METHODS = ['google', 'microsoft', 'github', 'sso'] as const

type ExternalSignUpMethod = (typeof EXTERNAL_SIGN_UP_METHODS)[number]

function parseExternalSignUpMethod(
  value: string | null | undefined
): ExternalSignUpMethod | undefined {
  return EXTERNAL_SIGN_UP_METHODS.find((method) => method === value)
}

interface ExternalSignUp {
  /** The browser's current marker, present only under measurement consent. */
  marker: string | null | undefined
  providerId: string
  /** Whether an SSO callback created the account; its provider ID is customer-chosen. */
  isSso: boolean
}

/**
 * The marker to send back for a newly created account, or `undefined` when the
 * browser did not ask for one or the account came from no external sign-up.
 */
export function resolveExternalSignUpMarker({
  marker,
  providerId,
  isSso,
}: ExternalSignUp): ExternalSignUpMethod | undefined {
  if (!marker) return undefined
  return isSso ? 'sso' : parseExternalSignUpMethod(providerId)
}

/**
 * Asks the server to report a sign-up finished at an identity provider. Call
 * only after the caller has verified measurement consent, passing when that
 * grant lapses (epoch ms) so the marker never outlives it. Keeps a method the
 * browser has not reported yet.
 */
export function markSignUpPending(consentExpiresAt?: number): void {
  if (parseExternalSignUpMethod(readBrowserCookie(SIGN_UP_MARKER_COOKIE))) return
  const maxAgeSeconds =
    consentExpiresAt === undefined
      ? SIGN_UP_MARKER_MAX_AGE_SECONDS
      : Math.min(SIGN_UP_MARKER_MAX_AGE_SECONDS, Math.floor((consentExpiresAt - Date.now()) / 1000))
  if (maxAgeSeconds > 0) writeCookie(SIGN_UP_MARKER_COOKIE, PENDING_SIGN_UP, maxAgeSeconds)
}

/** Returns a finished external sign-up's method once, deleting the marker. */
export function takeExternalSignUpMethod(): ExternalSignUpMethod | undefined {
  const method = parseExternalSignUpMethod(readBrowserCookie(SIGN_UP_MARKER_COOKIE))
  if (method) clearSignUpMarker()
  return method
}

/** Deletes the marker once it is used, or measurement consent is withdrawn or expires. */
export function clearSignUpMarker(): void {
  if (readBrowserCookie(SIGN_UP_MARKER_COOKIE) !== undefined) {
    writeCookie(SIGN_UP_MARKER_COOKIE, '', 0)
  }
}
