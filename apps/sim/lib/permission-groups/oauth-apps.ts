import { unwrapIpv6Brackets } from '@sim/security/hostnames'

/** IPv4 loopback (127.0.0.0/8) and IPv4-mapped IPv6 loopback, in the WHATWG URL parser's canonical form. */
const LOOPBACK_IP = /^(?:127(?:\.\d{1,3}){3}|::1|::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4})$/

/**
 * Whether only the member's own device answers a parsed URL's `hostname`: a
 * `localhost` name (RFC 6761), any loopback address, or the unspecified
 * address. The URL parser already rewrites shorthand and hex IP forms, such as
 * `127.1`, to the canonical forms matched here.
 */
function isDeviceHost(hostname: string): boolean {
  const host = unwrapIpv6Brackets(hostname.replace(/\.$/, ''))
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  return host === '0.0.0.0' || host === '::' || LOOPBACK_IP.test(host)
}

/**
 * Where an OAuth app receives its authorization code.
 *
 * - `web`: an HTTPS callback. The code is delivered only to that origin, so
 *   the origin identifies the app even though its registered name is
 *   self-reported.
 * - `loopback`: a callback on the member's own device. Any program there can
 *   listen on a loopback port, so these apps can't be told apart, except by a
 *   port one of them always uses.
 * - `scheme`: an app link such as `cursor://`, claimed by an installed app.
 */
type OAuthRedirectTarget =
  | { kind: 'web'; origin: string }
  | { kind: 'loopback'; port: string }
  | { kind: 'scheme'; scheme: string }
  | { kind: 'invalid' }

function classifyOAuthRedirectUri(uri: string): OAuthRedirectTarget {
  if (!URL.canParse(uri)) return { kind: 'invalid' }
  const url = new URL(uri)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { kind: 'scheme', scheme: url.protocol }
  }
  if (isDeviceHost(url.hostname)) return { kind: 'loopback', port: url.port }
  return url.protocol === 'https:' ? { kind: 'web', origin: url.origin } : { kind: 'invalid' }
}

/** Cursor's fixed loopback callback port, so allowing command-line apps can leave Cursor out. */
const CURSOR_LOOPBACK_PORT = '8787'

interface OAuthAppPreset {
  label: string
  description: string
  matches: (target: OAuthRedirectTarget) => boolean
}

/** The apps an admin can allow by name, in the order the admin editor lists them. */
export const OAUTH_APP_IDS = ['claude', 'chatgpt', 'devin', 'command-line', 'cursor'] as const

export type OAuthAppId = (typeof OAUTH_APP_IDS)[number]

function webOrigins(...origins: string[]) {
  return (target: OAuthRedirectTarget) => target.kind === 'web' && origins.includes(target.origin)
}

const isCursorCloud = webOrigins('https://cursor.com', 'https://www.cursor.com')

/**
 * Each named app is matched by where it receives its code, never by the name
 * it registers, so Sim keeps the mapping and an app moving its callback is
 * fixed here for every organization.
 */
export const OAUTH_APPS: Record<OAuthAppId, OAuthAppPreset> = {
  claude: {
    label: 'Claude',
    description: 'Claude on the web, Desktop and mobile',
    matches: webOrigins('https://claude.ai', 'https://claude.com'),
  },
  chatgpt: {
    label: 'ChatGPT',
    description: 'ChatGPT apps and connectors, including Enterprise',
    matches: webOrigins('https://chatgpt.com'),
  },
  devin: {
    label: 'Devin',
    description: 'Devin on the web',
    matches: webOrigins('https://api.devin.ai'),
  },
  cursor: {
    label: 'Cursor',
    description: 'Cursor, including its cloud agents',
    matches: (target) =>
      (target.kind === 'scheme' && target.scheme === 'cursor:') ||
      (target.kind === 'loopback' && target.port === CURSOR_LOOPBACK_PORT) ||
      isCursorCloud(target),
  },
  'command-line': {
    label: 'Command-line apps',
    description:
      'Claude Code, Codex CLI, Devin CLI and any other app that signs in on the member’s own device',
    matches: (target) => target.kind === 'loopback' && target.port !== CURSOR_LOOPBACK_PORT,
  },
}

/** Whether an `allowedOAuthApps` entry names an app rather than a custom origin. */
export function isOAuthAppId(value: string): value is OAuthAppId {
  return (OAUTH_APP_IDS as readonly string[]).includes(value)
}

/**
 * The HTTPS origin of a callback URL or bare host an admin typed, or `null`
 * when it is not a web address.
 */
export function toOAuthAppOrigin(input: string): string | null {
  const trimmed = input.trim()
  const target = classifyOAuthRedirectUri(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
  return target.kind === 'web' ? target.origin : null
}

/** Whether `value` is a canonical HTTPS origin, the form a custom app is listed in. */
export function isOAuthAppOrigin(value: string): boolean {
  return toOAuthAppOrigin(value) === value
}

/**
 * Whether a callback is allowed by `entries`, the app ids and HTTPS origins of
 * an `allowedOAuthApps` list. An unreadable callback matches nothing.
 */
export function isOAuthRedirectAllowed(entries: readonly string[], redirectUri: string): boolean {
  const target = classifyOAuthRedirectUri(redirectUri)
  if (target.kind === 'invalid') return false
  return entries.some((entry) =>
    isOAuthAppId(entry)
      ? OAUTH_APPS[entry].matches(target)
      : target.kind === 'web' && target.origin === entry
  )
}
