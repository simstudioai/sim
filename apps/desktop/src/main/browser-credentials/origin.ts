import { parse } from 'tldts'

/**
 * Origin normalization for credential matching.
 *
 * A credential belongs to `scheme + host + effective port`: `https://x.com` is
 * not `http://x.com`. The default choice is always that exact origin. A login
 * saved on another subdomain of the same registrable domain is offered only as
 * a labeled, secondary choice, and only under the narrow rule in
 * {@link isSameSiteOrigin} — widening is easy to get wrong, and getting it
 * wrong means a password typed into the wrong site.
 */

/** Ports that are implied by the scheme and must not change identity. */
const DEFAULT_PORTS: Record<string, string> = { 'https:': '443', 'http:': '80' }

/**
 * The canonical origin for `value`, or null when it cannot host a credential.
 *
 * Rejects everything that is not http(s): `file:`, `data:`, `javascript:`, and
 * opaque origins have no trustworthy identity to bind a password to.
 */
export function normalizeOrigin(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (!url.hostname) return null

  const port = url.port && url.port !== DEFAULT_PORTS[url.protocol] ? `:${url.port}` : ''
  return `${url.protocol}//${url.hostname.toLowerCase()}${port}`
}

/** Usernames compare case-sensitively but ignore surrounding whitespace. */
export function normalizeUsername(username: string): string {
  return username.trim()
}

/**
 * Whether `credentialOrigin` is another host on the same registrable domain
 * (eTLD+1, from the Public Suffix List with private suffixes counted, so
 * `alice.github.io` and `bob.github.io` are different sites) as `pageOrigin`.
 *
 * Both must be HTTPS on the default port, under a suffix the list actually
 * names. IPs, single-label hosts, bare suffixes, and names under an unlisted
 * suffix (`*.localhost`, `*.corp`) never widen. The exact origin is not
 * "same-site" here; callers match it separately.
 */
export function isSameSiteOrigin(pageOrigin: string, credentialOrigin: string): boolean {
  if (pageOrigin === credentialOrigin) return false
  const page = registrableDomain(pageOrigin)
  return page !== null && page === registrableDomain(credentialOrigin)
}

/** The eTLD+1 an origin may share logins across, or null when it never widens. */
export function registrableDomain(origin: string): string | null {
  if (normalizeOrigin(origin) !== origin) return null
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.port) return null
  const parsed = parse(url.hostname, { allowPrivateDomains: true })
  if (parsed.isIp || !(parsed.isIcann || parsed.isPrivate)) return null
  return parsed.domain
}
