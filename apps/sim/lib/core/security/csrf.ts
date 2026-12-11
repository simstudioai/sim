import { parseOriginList } from '@sim/utils/url'
import { getSessionCookie } from 'better-auth/cookies'
import type { NextRequest } from 'next/server'
import { getEnv } from '@/lib/core/config/env'
import { getBrowserExtensionOrigins } from '@/lib/core/security/extension'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** The request's own origin as the client addressed it, behind a proxy or not. */
function requestOrigin(request: NextRequest): string {
  const host =
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    request.headers.get('host') ||
    request.nextUrl.host
  const protocol =
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
    request.nextUrl.protocol.replace(/:$/, '')
  return `${protocol}://${host}`
}

/**
 * The origins whose pages may send a cookie-authenticated mutation: the app itself, the realtime
 * server, `TRUSTED_ORIGINS` (the same list sign-in already requires for every other public host),
 * and the deployment's own browser extensions.
 */
function approvedOrigins(request: NextRequest): Set<string> {
  return new Set([
    requestOrigin(request),
    ...parseOriginList(
      [getEnv('NEXT_PUBLIC_APP_URL'), getEnv('NEXT_PUBLIC_SOCKET_URL'), getEnv('TRUSTED_ORIGINS')]
        .filter(Boolean)
        .join(',')
    ),
    ...getBrowserExtensionOrigins(),
  ])
}

/**
 * Whether a state-changing request rides a session cookie from a page this deployment does not
 * own, and must be refused. `SameSite=Lax` stops other sites' cookies but not a sibling subdomain
 * of the same site, and the JSON routes accept a `text/plain` body that needs no preflight, so
 * the browser's own `Sec-Fetch-Site` and `Origin` decide:
 *
 * - `same-origin` or `none` (typed into the address bar, or sent by the desktop app's main
 *   process) passes.
 * - An `Origin` on the approved list passes; `same-site` alone does not.
 * - A request with neither header is not from a browser page, so it cannot be a forgery.
 * - Anything else is refused, including `Origin: null` from a sandboxed frame.
 *
 * Requests without a session cookie pass untouched: signed webhooks, cross-site embeds and
 * identity-provider callbacks, which `SameSite=Lax` never sends the cookie to. So do requests
 * carrying an API key or bearer token, which authenticate with that instead: a page can attach
 * those headers only after a CORS preflight the app approved, so they cannot be a forgery.
 */
export function isForeignSessionMutation(request: NextRequest): boolean {
  if (!UNSAFE_METHODS.has(request.method)) return false
  if (!getSessionCookie(request)) return false
  if (request.headers.has('authorization') || request.headers.has('x-api-key')) return false
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite === 'same-origin' || fetchSite === 'none') return false
  const origin = request.headers.get('origin')
  if (origin === null) return fetchSite !== null
  return !approvedOrigins(request).has(origin)
}
