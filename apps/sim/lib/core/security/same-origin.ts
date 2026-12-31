import type { NextRequest } from 'next/server'
import { isSameOrigin } from '@/lib/core/utils/validation'

/**
 * Returns true when a request is provably cross-site — a browser fetch driven
 * from a different site than our own. Used to reject session-cookie CSRF on
 * state-changing routes.
 *
 * `Sec-Fetch-Site` is browser-set and a forbidden header, so page JavaScript
 * cannot forge it. A cross-site browser request always reports `cross-site`.
 * A `same-site` sibling subdomain is refused earlier, by the proxy's origin
 * check (`isForeignSessionMutation`), unless it is an approved origin.
 *
 * This is CSRF protection only. It does not defend against a non-browser client
 * that forges headers directly (no header check can); that surface is covered by
 * the credit and execution rate-limit gates.
 */
export function isCrossSiteSessionRequest(req: NextRequest): boolean {
  return req.headers.get('sec-fetch-site') === 'cross-site'
}

/**
 * The strict counterpart of {@link isCrossSiteSessionRequest}, for a session form POST that
 * enrolls or grants something: true only when the browser reports the request came from a page
 * on this origin. `Sec-Fetch-Site` and `Origin` are browser-set and page script cannot forge
 * either, so a cross-site form or a `same-site` sibling subdomain is refused, and so is a client
 * that sends neither.
 */
export function isSameOriginSessionRequest(req: NextRequest): boolean {
  const fetchSite = req.headers.get('sec-fetch-site')
  if (fetchSite) return fetchSite === 'same-origin'
  const origin = req.headers.get('origin')
  return origin !== null && isSameOrigin(origin)
}
