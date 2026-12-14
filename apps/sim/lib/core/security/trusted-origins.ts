import { parseOriginList } from '@sim/utils/url'
import { getEnv } from '@/lib/core/config/env'
import { getBaseUrl } from '@/lib/core/utils/urls'

/**
 * The origins the app's own pages are served from: `NEXT_PUBLIC_APP_URL`, the realtime server, and
 * `TRUSTED_ORIGINS`. Sign-in trusts these (Better Auth's `trustedOrigins`), and so does the check
 * on cookie-authenticated API writes, so a host either works for both or for neither.
 */
export function getTrustedOrigins(onInvalid?: (value: string) => void): string[] {
  const socketUrl = getEnv('NEXT_PUBLIC_SOCKET_URL')
  return [
    getBaseUrl(),
    ...(socketUrl ? [socketUrl] : []),
    ...parseOriginList(getEnv('TRUSTED_ORIGINS'), onInvalid),
  ]
}
