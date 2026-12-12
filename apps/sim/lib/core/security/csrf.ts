import { parseOriginList } from '@sim/utils/url'
import { getSessionCookie } from 'better-auth/cookies'
import { type NextRequest, NextResponse } from 'next/server'
import { getBrowserExtensionOrigins } from '@/lib/core/security/extension'
import { getTrustedOrigins } from '@/lib/core/security/trusted-origins'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** The host the client addressed, as the edge proxy forwarded it, else the request's own. */
export function getRequestHost(request: NextRequest): string {
  return (
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    request.headers.get('host') ||
    request.nextUrl.host
  )
}

/**
 * The origins whose pages may send a cookie-authenticated mutation: the request's own origin, the
 * origins sign-in trusts, and the deployment's own browser extensions.
 */
function approvedOrigins(request: NextRequest): Set<string> {
  const protocol =
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
    request.nextUrl.protocol.replace(/:$/, '')
  return new Set([
    `${protocol}://${getRequestHost(request)}`,
    ...parseOriginList(getTrustedOrigins().join(',')),
    ...getBrowserExtensionOrigins(),
  ])
}

/**
 * Whether a state-changing request rides a session cookie from a page this deployment does not
 * own. `SameSite=Lax` stops other sites' cookies but not a sibling subdomain of the same site, and
 * the JSON routes accept a `text/plain` body that needs no preflight, so the browser's own
 * `Sec-Fetch-Site` and `Origin` decide:
 *
 * - `same-origin` or `none` (typed into the address bar, or sent by the desktop app's main
 *   process) passes.
 * - An `Origin` on the approved list passes; `same-site` alone does not.
 * - A request with neither header is not from a browser page, so it cannot be a forgery.
 * - Anything else is foreign, including `Origin: null` from a sandboxed frame.
 *
 * Requests without a session cookie pass untouched. So do requests carrying an API key or bearer
 * token, which authenticate with that instead: a page can attach those headers only after a CORS
 * preflight the app approved, so they cannot be a forgery.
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

/**
 * Removes the session cookie from a request to a public endpoint that other sites' pages may post
 * to, so it runs as an anonymous visitor rather than as whoever is signed in.
 */
export function dropSessionCookie(request: NextRequest): void {
  const names = request.cookies.getAll().map(({ name }) => name)
  request.cookies.delete(names.filter((name) => /better-auth[.-]session_token$/.test(name)))
}

/** The refusal for a request {@link isForeignSessionMutation} matches. */
export function foreignSessionMutationResponse(): NextResponse {
  return NextResponse.json({ error: 'This request must come from the app itself' }, { status: 403 })
}
