import { truncate } from '@sim/utils/string'

/**
 * Sanitize URLs for logging by stripping query/hash and truncating.
 */
export function sanitizeUrlForLog(url: string, maxLength = 120): string {
  if (!url) return ''

  const trimmed = url.trim()
  try {
    const hasProtocol = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)
    const parsed = new URL(trimmed, hasProtocol ? undefined : 'http://localhost')
    const origin = parsed.origin === 'null' ? '' : parsed.origin
    const sanitized = `${origin}${maskPathCredential(parsed.pathname)}`
    const result = sanitized || parsed.pathname || trimmed
    return truncate(result, maxLength)
  } catch {
    const withoutQuery = trimmed.split('?')[0].split('#')[0]
    return truncate(withoutQuery, maxLength)
  }
}

/** API paths whose next segment is itself a credential: whoever holds the URL can use it. */
const CREDENTIAL_PATH =
  /^(\/api\/(?:auth\/reset-password|credential-groups\/enroll|mothership\/sandbox|files\/public)\/)[^/]+/

/** Hides the credential in a path, so reading the logs never grants what the link does. */
export function maskPathCredential(pathname: string): string {
  return pathname.replace(CREDENTIAL_PATH, '$1[redacted]')
}
