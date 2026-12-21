import { unwrapIpv6Brackets } from '@sim/security/hostnames'
import { SIM_CLI_CLIENT_ID } from '@/lib/auth/oauth-provider'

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
 *   loopback IP callback (RFC 8252), so only the name a client registered
 *   tells these apps apart, and any of them could copy another's.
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
  /** Whether a web or app-link callback is this app's. */
  matches?: (target: OAuthRedirectTarget) => boolean
  /**
   * The names this app registers, lowercased. A loopback callback can't tell
   * apps apart, so it counts as the app's only when the client's registered
   * name is one of `exact` or starts with one of `prefix`.
   */
  clientNames?: { exact?: readonly string[]; prefix?: readonly string[] }
  /** A client Sim registers itself, recognized by its id, which no other app can register. */
  clientId?: string
}

/**
 * The command-line apps an admin can allow one at a time, matched by the name
 * they register. `'command-line-other'` is every loopback client no app claims,
 * so listing them all allows what `'command-line'` does, except a loopback-only
 * client named after Cursor, VS Code or Grok, which only those apps or
 * `'command-line'` allow.
 *
 * Changing which clients any app claims by id or name changes what a saved
 * `'command-line-other'` allows, so each change comes with a data change:
 *
 * - Adding an id here, or giving another app such as Cursor names to claim,
 *   moves those clients out of "other". Backfill the new id into every stored
 *   `allowedOAuthApps` list that contains `'command-line-other'`, or those
 *   organizations lose that app.
 * - When an app renames itself, add the new name to its `clientNames` and keep
 *   the old one, or its clients fall into "other".
 *
 * `capabilities.test.ts` pins every app's claimed ids and names, so a change
 * fails until the pinned copy is updated alongside the backfill.
 */
export const COMMAND_LINE_APP_IDS = [
  'claude-code',
  'codex',
  'sim-cli',
  'gemini-cli',
  'copilot-cli',
  'opencode',
  'kiro-cli',
  'devin-cli',
  'command-line-other',
] as const

/**
 * The apps an admin can allow by name. The editor lists them in this order,
 * with {@link COMMAND_LINE_APP_IDS} under `'command-line'`, which allows them all.
 */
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
  ...COMMAND_LINE_APP_IDS,
] as const

export type OAuthAppId = (typeof OAUTH_APP_IDS)[number]

type CommandLineAppId = (typeof COMMAND_LINE_APP_IDS)[number]

export function isCommandLineAppId(id: string): id is CommandLineAppId {
  return (COMMAND_LINE_APP_IDS as readonly string[]).includes(id)
}

function webOrigins(...origins: string[]) {
  return (target: OAuthRedirectTarget) => target.kind === 'web' && origins.includes(target.origin)
}

const isCursorCloud = webOrigins('https://cursor.com', 'https://www.cursor.com')

/**
 * Each named app is matched by where it receives its code. Its name counts
 * only for a loopback callback, which nothing else identifies, so Sim keeps
 * the mapping and an app moving its callback or renaming itself is fixed here
 * for every organization.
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
      'Most are identified by the name they report, which another app could copy. Checking this group also allows any other app on a member’s device.',
  },
  /** Cursor's app link and cloud agents, plus the loopback callback it registers beside them. */
  cursor: {
    label: 'Cursor',
    matches: (target) =>
      (target.kind === 'scheme' && target.scheme === 'cursor:') || isCursorCloud(target),
    clientNames: { exact: ['cursor'] },
  },
  vscode: {
    label: 'VS Code',
    matches: webOrigins('https://vscode.dev', 'https://insiders.vscode.dev'),
    /** VS Code registers its product name, which differs per build. */
    clientNames: { exact: ['visual studio code', 'visual studio code - insiders', 'code - oss'] },
  },
  grok: {
    label: 'Grok',
    matches: webOrigins('https://grok.com', 'https://console.x.ai'),
    clientNames: { exact: ['grok'] },
  },
  /** Claude Code registers once per server, as `Claude Code (<server name>)`. */
  'claude-code': { label: 'Claude Code', clientNames: { prefix: ['claude code ('] } },
  codex: { label: 'Codex', clientNames: { exact: ['codex'] } },
  /** Seeded by the OAuth lifecycle; a client that only calls itself "Sim CLI" is another app. */
  'sim-cli': { label: 'Sim CLI', clientId: SIM_CLI_CLIENT_ID },
  'gemini-cli': { label: 'Gemini CLI', clientNames: { exact: ['gemini cli mcp client'] } },
  'copilot-cli': { label: 'GitHub Copilot CLI', clientNames: { exact: ['github copilot cli'] } },
  opencode: { label: 'OpenCode', clientNames: { exact: ['opencode'] } },
  /** Kiro's IDE registers the same name, so this entry covers it too. */
  'kiro-cli': { label: 'Kiro CLI', clientNames: { exact: ['kiro'] } },
  'devin-cli': { label: 'Devin CLI', clientNames: { exact: ['devin cli'] } },
  'command-line-other': {
    label: 'Other command-line apps',
    description: 'Any app on a member’s device not named above.',
  },
}

/** How a registered client name is compared: trimmed and lowercased, never by substring. */
function normalizeClientName(name: string | null): string {
  return name?.trim().toLowerCase() ?? ''
}

function claimsClient(preset: OAuthAppPreset, clientId: string | null, name: string): boolean {
  if (preset.clientId) return clientId === preset.clientId
  if (!name || !preset.clientNames) return false
  const { exact = [], prefix = [] } = preset.clientNames
  return exact.includes(name) || prefix.some((start) => name.startsWith(start))
}

/**
 * Whether a loopback callback is allowed for `client`.
 *
 * `'command-line'` allows every one. Otherwise the client must be listed by
 * the app that claims its id or name, a command-line app or one such as Cursor
 * that registers a loopback callback beside its own, or by
 * `'command-line-other'` when no app claims it. A name is self-reported, so
 * this tells honest apps apart but can't stop one copying another's name.
 */
function isLoopbackAllowed(
  entries: readonly string[],
  { clientId, clientName }: Omit<OAuthClientCallback, 'redirectUri'>
): boolean {
  return entries.includes('command-line') || entries.includes(loopbackAppOf(clientId, clientName))
}

/** The app a loopback client belongs to: the one claiming its id or name, else "other". */
function loopbackAppOf(clientId: string | null, clientName: string | null): OAuthAppId {
  const name = normalizeClientName(clientName)
  return (
    OAUTH_APP_IDS.find((id) => claimsClient(OAUTH_APPS[id], clientId, name)) ?? 'command-line-other'
  )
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

/** One callback of an OAuth client, with the client's id and the name it registered. */
export interface OAuthClientCallback {
  redirectUri: string
  /** `null` where no client is registered yet, such as a setup page describing an app. */
  clientId: string | null
  clientName: string | null
}

/**
 * Whether one callback of a client is allowed by `entries`, the app ids and
 * HTTPS origins of an `allowedOAuthApps` list. The client's id and name count
 * only for a loopback callback. An unreadable callback matches nothing.
 */
export function isOAuthRedirectAllowed(
  entries: readonly string[],
  { redirectUri, ...client }: OAuthClientCallback
): boolean {
  const target = classifyOAuthRedirectUri(redirectUri)
  if (target.kind === 'invalid') return false
  if (target.kind === 'loopback') return isLoopbackAllowed(entries, client)
  return entries.some((entry) =>
    isOAuthAppId(entry)
      ? (OAUTH_APPS[entry].matches?.(target) ?? false)
      : target.kind === 'web' && target.origin === entry
  )
}

/** An OAuth client as it registered, which is everything {@link oauthAppOf} reads. */
interface OAuthClientRegistration {
  clientId: string
  name: string | null
  redirectUris: readonly string[]
}

/**
 * The app a client belongs to, as an admin's allow list names it, so installs
 * of one app are counted and revoked together.
 *
 * - A web or app-link client is the named app its callbacks match, else its
 *   first HTTPS origin.
 * - A client only on the member's device is the command-line app its id or
 *   name belongs to, an app such as Cursor that claims its name, else
 *   `'command-line-other'`.
 * - A client with an unknown app link is that scheme, which the installed app
 *   claims, so unrelated clients that share a name never share a row.
 * - Anything else stands alone, keyed by its client id.
 *
 * The key is an allow-list entry (an app id or an origin) except for those last
 * two cases, where it is `scheme:` and the scheme, or `client:` and the id.
 */
export function oauthAppOf(client: OAuthClientRegistration): { key: string; label: string } {
  const targets = client.redirectUris.map(classifyOAuthRedirectUri)
  const named = OAUTH_APP_IDS.find((id) =>
    targets.some((target) => target.kind !== 'loopback' && OAUTH_APPS[id].matches?.(target))
  )
  if (named) return { key: named, label: OAUTH_APPS[named].label }
  const web = targets.find((target) => target.kind === 'web')
  if (web?.kind === 'web') return { key: web.origin, label: new URL(web.origin).host }
  if (targets.some((target) => target.kind === 'loopback')) {
    const app = loopbackAppOf(client.clientId, client.name)
    return { key: app, label: OAUTH_APPS[app].label }
  }
  /** An app link is claimed by the app installed for it, so it outlasts the self-reported name. */
  const scheme = targets.find((target) => target.kind === 'scheme')
  const label = client.name?.trim() || 'Unnamed app'
  if (scheme?.kind === 'scheme') return { key: `scheme:${scheme.scheme}`, label }
  return { key: `client:${client.clientId}`, label }
}
