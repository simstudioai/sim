import { isLoopbackIp, unwrapIpv6Brackets } from '@sim/security/ssrf'

/**
 * Whether only the member's own device answers `hostname`: a `localhost` name
 * (RFC 6761), any loopback address including IPv4-mapped ones, or the
 * unspecified address. RFC 8252 §7.3 lets a native app listen on any loopback
 * port, so the port never distinguishes one app from another.
 */
function isDeviceHost(hostname: string): boolean {
  const host = unwrapIpv6Brackets(hostname.replace(/\.$/, ''))
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  return host === '0.0.0.0' || host === '::' || isLoopbackIp(host)
}

/**
 * Where an OAuth app receives its authorization code.
 *
 * - `local`: a loopback callback or an app scheme such as `cursor://`. Any
 *   program on the device can claim one, so these apps cannot be told apart.
 * - `web`: an HTTPS callback. The code is delivered only to that origin, so a
 *   client copying another app's callback never receives a token, and the
 *   origin identifies the app even though its name is self-reported.
 */
export type OAuthRedirectTarget =
  | { kind: 'local' }
  | { kind: 'web'; origin: string }
  | { kind: 'invalid' }

export function classifyOAuthRedirectUri(uri: string): OAuthRedirectTarget {
  if (!URL.canParse(uri)) return { kind: 'invalid' }
  const url = new URL(uri)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'local' }
  if (isDeviceHost(url.hostname)) return { kind: 'local' }
  return url.protocol === 'https:' ? { kind: 'web', origin: url.origin } : { kind: 'invalid' }
}

/** Whether `value` is a canonical HTTPS origin, the form an allowed web app is listed in. */
export function isOAuthClientOrigin(value: string): boolean {
  const target = classifyOAuthRedirectUri(value)
  return target.kind === 'web' && target.origin === value
}
