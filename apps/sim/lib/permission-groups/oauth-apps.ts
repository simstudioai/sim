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
 *   register and listen on any loopback port, and sign-in accepts any port on a
 *   loopback IP callback (RFC 8252), so these apps can't be told apart.
 * - `scheme`: an app link such as `cursor://`, claimed by an installed app.
 */
type OAuthRedirectTarget =
  | { kind: 'web'; origin: string }
  | { kind: 'loopback' }
  | { kind: 'scheme'; scheme: string }
  | { kind: 'invalid' }

function classifyOAuthRedirectUri(uri: string): OAuthRedirectTarget {
  if (!URL.canParse(uri)) return { kind: 'invalid' }
  const url = new URL(uri)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { kind: 'scheme', scheme: url.protocol }
  }
  if (isDeviceHost(url.hostname)) return { kind: 'loopback' }
  return url.protocol === 'https:' ? { kind: 'web', origin: url.origin } : { kind: 'invalid' }
}

interface OAuthAppPreset {
  label: string
  description?: string
  /** Another app this one can't sign in without, because it registers that app's callback too. */
  requires?: OAuthAppId
  matches: (target: OAuthRedirectTarget) => boolean
}

/** The apps an admin can allow by name, in the order the admin editor lists them. */
export const OAUTH_APP_IDS = [
  'claude',
  'chatgpt',
  'gemini',
  'perplexity',
  'mistral',
  'devin',
  'notion',
  'antigravity',
  'replit',
  'lovable',
  'dust',
  'v0',
  'make',
  'command-line',
  'cursor',
  'vscode',
  'grok',
] as const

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
    matches: webOrigins('https://claude.ai', 'https://claude.com'),
  },
  chatgpt: {
    label: 'ChatGPT',
    matches: webOrigins('https://chatgpt.com'),
  },
  /** Google registers its production, sandbox, and test callbacks together. */
  gemini: {
    label: 'Gemini',
    matches: webOrigins(
      'https://oauth-redirect.googleusercontent.com',
      'https://oauth-redirect-sandbox.googleusercontent.com',
      'https://oauth-redirect-test.googleusercontent.com'
    ),
  },
  /** Perplexity publishes its production, staging, and testing callbacks together. */
  perplexity: {
    label: 'Perplexity',
    matches: webOrigins(
      ...['www', 'enterprise', 'staging', 'testing'].flatMap((host) => [
        `https://${host}.perplexity.ai`,
        `https://${host}.perplexity.com`,
      ])
    ),
  },
  mistral: {
    label: 'Mistral',
    matches: webOrigins('https://callback.mistral.ai'),
  },
  devin: {
    label: 'Devin',
    matches: webOrigins('https://api.devin.ai'),
  },
  notion: {
    label: 'Notion',
    matches: webOrigins('https://app.notion.com', 'https://www.notion.so'),
  },
  antigravity: {
    label: 'Antigravity',
    matches: webOrigins('https://antigravity.google'),
  },
  replit: {
    label: 'Replit',
    matches: webOrigins('https://replit.com'),
  },
  lovable: {
    label: 'Lovable',
    matches: webOrigins('https://api.lovable.dev'),
  },
  dust: {
    label: 'Dust',
    matches: webOrigins('https://dust.tt', 'https://eu.dust.tt'),
  },
  v0: {
    label: 'v0',
    matches: webOrigins('https://v0.app'),
  },
  make: {
    label: 'Make',
    matches: webOrigins('https://www.make.com'),
  },
  'command-line': {
    label: 'Command-line apps',
    description:
      'Any app on a member’s device, including the Sim CLI, Claude Code, Codex, and Devin CLI.',
    matches: (target) => target.kind === 'loopback',
  },
  cursor: {
    label: 'Cursor',
    requires: 'command-line',
    matches: (target) =>
      (target.kind === 'scheme' && target.scheme === 'cursor:') || isCursorCloud(target),
  },
  vscode: {
    label: 'VS Code',
    requires: 'command-line',
    matches: webOrigins('https://vscode.dev', 'https://insiders.vscode.dev'),
  },
  grok: {
    label: 'Grok',
    requires: 'command-line',
    matches: webOrigins('https://grok.com', 'https://console.x.ai'),
  },
}

/** Whether an `allowedOAuthApps` entry names an app rather than a custom origin. */
export function isOAuthAppId(value: string): value is OAuthAppId {
  return (OAUTH_APP_IDS as readonly string[]).includes(value)
}

/** A dotted DNS name, so a typed app name or a wildcard is not taken for an address. */
const DNS_HOST = /^(?:[a-z0-9_-]+\.)+[a-z0-9-]+$/

/**
 * The HTTPS origin of a callback URL or bare host an admin typed, or `null`
 * when it is not a web address.
 */
export function toOAuthAppOrigin(input: string): string | null {
  const trimmed = input.trim()
  const target = classifyOAuthRedirectUri(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
  return target.kind === 'web' && DNS_HOST.test(new URL(target.origin).hostname)
    ? target.origin
    : null
}

/**
 * Whether `value` is a canonical HTTPS origin, the form a custom app is listed in.
 * A wildcard parses as a hostname but matches no callback, so it is refused.
 */
export function isOAuthAppOrigin(value: string): boolean {
  const target = classifyOAuthRedirectUri(value)
  return target.kind === 'web' && target.origin === value && !value.includes('*')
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
