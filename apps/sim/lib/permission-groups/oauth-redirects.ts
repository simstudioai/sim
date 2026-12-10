/**
 * Hosts only the member's own device answers. RFC 8252 §7.3 lets a native app
 * listen on any loopback port, so the port never distinguishes one app from another.
 */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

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
  if (LOOPBACK_HOSTS.has(url.hostname)) return { kind: 'local' }
  return url.protocol === 'https:' ? { kind: 'web', origin: url.origin } : { kind: 'invalid' }
}

/** Whether `value` is a canonical HTTPS origin, the form an allowed web app is listed in. */
export function isOAuthClientOrigin(value: string): boolean {
  const target = classifyOAuthRedirectUri(value)
  return target.kind === 'web' && target.origin === value
}
