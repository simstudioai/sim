import { safeCompare } from '@sim/security/compare'
import { hmacSha256Base64 } from '@sim/security/hmac'
import { normalizeEmail } from '@sim/utils/string'
import { env } from '@/lib/core/config/env'

const REQUEST_HANDLE_LENGTH = 22

/**
 * The `for` value of a connect URL built for one person: a keyed hash of the group and their
 * address. The connect page recomputes it for the signed-in viewer, so it can tell "this link was
 * sent to someone else" without the link revealing the address, and never offers self-enrollment
 * to the wrong person. 22 base64url characters keep 132 bits.
 */
export function connectRequestHandle(credentialGroupId: string, email: string): string {
  return hmacSha256Base64(
    `credential-group-connect:${credentialGroupId}:${normalizeEmail(email)}`,
    env.BETTER_AUTH_SECRET
  )
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .slice(0, REQUEST_HANDLE_LENGTH)
}

/** Whether a connect URL's `for` value names `email`. */
export function connectRequestHandleMatches(
  handle: string,
  credentialGroupId: string,
  email: string
): boolean {
  return safeCompare(handle, connectRequestHandle(credentialGroupId, email))
}
