import { stripTrailingSlashes } from '@sim/utils/string'
import { refuseUnsafeTypedUrl } from '@/lib/core/security/input-validation'

/**
 * Normalizes a Jamf Pro address to the HTTPS base its APIs hang off (`/api` and
 * `/JSSResource`). Jamf Cloud serves both from the host root, so any pasted page URL
 * reduces to its origin. A self-hosted server may sit under a context path, which is
 * kept, without a trailing API path. Credentials, plain HTTP, queries, and encoded path
 * separators are refused, since this base later receives the client secret and tokens.
 */
export function normalizeJamfInstanceUrl(value: string): string {
  const invalid = () => new Error('Enter the HTTPS address of your Jamf Pro server')
  const typed = refuseUnsafeTypedUrl(value)
  const url = URL.parse(/^https?:\/\//i.test(typed) ? typed : `https://${typed}`)
  if (!url || url.protocol !== 'https:' || url.username || url.password) throw invalid()
  if (url.hostname.endsWith('.jamfcloud.com')) return url.origin
  if (url.search || url.hash || /%(?:2f|5c|2e)/i.test(url.pathname)) throw invalid()
  const path = stripTrailingSlashes(url.pathname).replace(/\/(?:api|JSSResource)(?:\/.*)?$/i, '')
  return `${url.origin}${path}`
}
