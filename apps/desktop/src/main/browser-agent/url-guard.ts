import type { BrowserNavigationRefusal } from '@sim/browser-protocol'
import { createLogger } from '@sim/logger'
import { DEFAULT_DNS_TIMEOUT_MS, resolveHostAddresses } from '@sim/security/dns'
import { isIpLiteral, isLoopbackIp, isPrivateIp, unwrapIpv6Brackets } from '@sim/security/ssrf'
import { getErrorMessage } from '@sim/utils/errors'
import type { Session } from 'electron'
import { LRUCache } from 'lru-cache'
import { parseHttpUrl } from '@/main/navigation'

const logger = createLogger('BrowserAgentUrlGuard')

/** Why the guard refused an address the user could have meant to reach. */
export type UrlGuardRefusal = Extract<BrowserNavigationRefusal, 'private-network'> | 'unresolved'

export interface UrlGuardResult {
  ok: boolean
  error?: string
  refusal?: UrlGuardRefusal
}

const OK: UrlGuardResult = { ok: true }

/**
 * A URL's host in the one form every guard here compares against.
 *
 * IPv6 brackets are unwrapped so the address classifiers see a bare address,
 * and a trailing dot is dropped — it is a legal absolute name that resolves the
 * same, so leaving it on would let `intranet.` and `intranet` be judged and
 * cached as two different hosts. Null when the URL does not parse or carries no
 * host, which every caller treats as nothing to block.
 */
function guardHost(rawUrl: string): string | null {
  let hostname: string
  try {
    hostname = new URL(rawUrl).hostname
  } catch {
    return null
  }
  return unwrapIpv6Brackets(hostname).replace(/\.$/, '') || null
}

const BLOCKED: UrlGuardResult = {
  ok: false,
  error: 'That address points to a private or internal network and was blocked.',
  refusal: 'private-network',
}

/** The session a request goes out through, which knows whether it reaches the host via a proxy. */
export type ProxyResolver = Pick<Session, 'resolveProxy'>

export interface NavigationRequest {
  /** The tab's contents id, so its lookups wait in its own lane; absent before a tab exists. */
  requester?: number
  session: ProxyResolver
}

/**
 * SSRF guard for agent-browser navigation. The embedded browser is a
 * general-purpose surface driven by model/tool input, so a navigation to a
 * loopback/RFC1918/link-local host (e.g. the `169.254.169.254` cloud-metadata
 * endpoint) would let a page's contents be read back through the read/snapshot
 * tools. This resolves the host the same way `apps/sim` does for outbound
 * fetches and blocks any that land on a private/reserved address — except
 * loopback, which is allowed (see {@link addressClass}).
 *
 * IP literals are classified directly; hostnames are DNS-resolved (or read from
 * a verdict {@link isBlockedSubresourceUrl} settled moments ago) and every returned
 * address is checked. Resolution failure fails CLOSED (blocks) unless the
 * session sends the host through a proxy: we can't confirm the host is public,
 * and Chromium resolves independently, so it could still reach a private
 * address our lookup missed — matching `validateUrlWithDNS` in `apps/sim`. The
 * residual DNS-rebinding TOCTOU window (our lookup vs Chromium's) is only fully
 * closable with egress firewalling; {@link isBlockedSubresourceUrl} covers what
 * a page loads.
 */
export async function checkAgentUrl(
  rawUrl: string,
  request: NavigationRequest
): Promise<UrlGuardResult> {
  const url = parseHttpUrl(rawUrl)
  if (!url) {
    return { ok: false, error: 'URL must be absolute and start with http:// or https://' }
  }

  const host = guardHost(url.href)
  if (!host) {
    return { ok: false, error: 'That address has no host to check.' }
  }

  let hostClass: HostClass
  try {
    hostClass = await classifyHost(host, {
      requester: request.requester ?? SHARED_REQUESTER,
      navigation: true,
      url: url.href,
      session: request.session,
    })
  } catch (error) {
    // Fail closed: an unresolved host can't be confirmed public, and Chromium
    // resolves independently, so it could still reach a private address.
    logger.warn('Agent navigation host did not resolve; blocking', {
      host,
      error: getErrorMessage(error),
    })
    return { ok: false, error: 'That address could not be resolved.', refusal: 'unresolved' }
  }
  if (hostClass === 'private') {
    logger.warn('Blocked agent navigation to a private network', { host })
    return BLOCKED
  }
  return OK
}

/**
 * Subresource types that skip hostname resolution.
 *
 * Fonts are high-volume and their response bytes are not exposed to the model,
 * so the residual is a load/error timing oracle — a documented, accepted trade
 * against a DNS lookup per asset. Images are not exempt: browser screenshots
 * make their rendered contents observable even when cross-origin reads are
 * otherwise blocked.
 *
 * Expressed as what is exempt rather than what is checked, so a resource type
 * Chromium labels differently than expected fails safe into the checked path —
 * `fetch` surfaces as `xhr` or `other` depending on version, and an allowlist
 * that missed the label in use would silently reopen the hole.
 */
const LITERAL_ONLY_RESOURCE_TYPES: ReadonlySet<string> = new Set(['font'])

type HostClass = 'public' | 'loopback' | 'private'

/**
 * An address's class for the embedded browser, which keeps off only `private` ones.
 *
 * Loopback is deliberately allowed: it is the user's own machine, and opening
 * a dev server on localhost is one of the most ordinary things to do in this
 * panel — the URL bar already assumes `http://` for it. This is an explicit
 * desktop-product capability, independent of whether terminal execution is
 * enabled or separately approval-gated.
 *
 * Every other private range stays blocked. Those are a different matter: the
 * LAN is other people's machines, and `169.254.169.254` is link-local rather
 * than loopback, so the cloud-metadata endpoint this guard exists for is
 * unaffected.
 */
function addressClass(ip: string): HostClass {
  if (!isPrivateIp(ip)) return 'public'
  return isLoopbackIp(ip) ? 'loopback' : 'private'
}

/** `localhost` and its subdomains, which Chromium answers with loopback without asking DNS. */
function isLoopbackName(host: string): boolean {
  const lower = host.toLowerCase()
  return lower === 'localhost' || lower.endsWith('.localhost')
}

/**
 * Lookups at once. Below libuv's four threadpool slots, which `getaddrinfo`
 * shares with every `fs` call in the main process, so a page naming hundreds of
 * hostnames cannot stall the settings write or the credential vault.
 */
const MAX_CONCURRENT_DNS_LOOKUPS = 3
/**
 * Slots only a top-level navigation may take, so a page and its workers leaving
 * subresource lookups hanging cannot hold navigations off.
 */
const NAVIGATION_ONLY_DNS_LOOKUPS = 1
const MAX_QUEUED_DNS_LOOKUPS = 64
/** One page's share of the queue, so a hostile page cannot fill it for every other tab. */
const MAX_QUEUED_DNS_LOOKUPS_PER_REQUESTER = 16

/** Who is waiting for a lookup: a tab's contents id, or {@link SHARED_REQUESTER}. */
type DnsRequester = number
/** Requests without a tab (workers), and checks made before a tab exists, take their turns together. */
const SHARED_REQUESTER: DnsRequester = -1

let activeDnsLookups = 0
let queuedDnsLookups = 0
interface DnsLookupWaiter {
  grant: () => void
  navigation: boolean
}
/**
 * Waiters per requester, served in turn so one busy page cannot starve the rest.
 * A navigation waits at the front of its tab's line.
 */
const dnsLookupWaiters = new Map<DnsRequester, DnsLookupWaiter[]>()

function canStartDnsLookup(navigation: boolean): boolean {
  const slots = navigation
    ? MAX_CONCURRENT_DNS_LOOKUPS
    : MAX_CONCURRENT_DNS_LOOKUPS - NAVIGATION_ONLY_DNS_LOOKUPS
  return activeDnsLookups < slots
}

/**
 * A lookup that never got a slot. Not a `DnsTimeoutError`: the resolver
 * gave no answer because it was never asked, so it says nothing about the name.
 */
function queueTimeout(host: string): Error {
  return new Error(`DNS lookup for ${host} waited too long for a slot`)
}

async function acquireDnsLookupSlot(
  host: string,
  { requester, navigation }: DnsLookupLane,
  deadline: number
): Promise<void> {
  if (canStartDnsLookup(navigation) && (navigation || !dnsLookupWaiters.has(requester))) {
    activeDnsLookups++
    return
  }
  const queue = dnsLookupWaiters.get(requester) ?? []
  if (
    queuedDnsLookups >= MAX_QUEUED_DNS_LOOKUPS ||
    queue.length >= MAX_QUEUED_DNS_LOOKUPS_PER_REQUESTER
  ) {
    throw new Error('DNS lookup queue is full')
  }
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0) throw queueTimeout(host)

  await new Promise<void>((resolve, reject) => {
    const waiter: DnsLookupWaiter = {
      grant: () => {
        clearTimeout(timer)
        resolve()
      },
      navigation,
    }
    const timer = setTimeout(() => {
      const waiting = dnsLookupWaiters.get(requester)
      const index = waiting?.indexOf(waiter) ?? -1
      if (waiting && index >= 0) {
        waiting.splice(index, 1)
        queuedDnsLookups--
        if (waiting.length === 0) dnsLookupWaiters.delete(requester)
      }
      reject(queueTimeout(host))
    }, remainingMs)
    if (navigation) queue.unshift(waiter)
    else queue.push(waiter)
    queuedDnsLookups++
    dnsLookupWaiters.set(requester, queue)
  })
}

/** Frees a slot and hands it to the next waiting requester whose turn it can start. */
function releaseDnsLookupSlot(): void {
  activeDnsLookups--
  for (const [waiting, queue] of [...dnsLookupWaiters]) {
    const next = queue[0]
    if (!next || !canStartDnsLookup(next.navigation)) continue
    queue.shift()
    queuedDnsLookups--
    // To the back of the line, so the next freed slot goes to someone else first.
    dnsLookupWaiters.delete(waiting)
    if (queue.length > 0) dnsLookupWaiters.set(waiting, queue)
    activeDnsLookups++
    next.grant()
    return
  }
}

/**
 * Resolves under the shared DNS budget. The slot is held until the lookup
 * itself settles, not until its deadline: `getaddrinfo` keeps its thread after
 * the caller stops waiting, so freeing the slot at the deadline let hung
 * lookups pile up on the threadpool anyway.
 */
async function resolveHostAddressesBounded(host: string, lane: DnsLookupLane) {
  const deadline = Date.now() + DEFAULT_DNS_TIMEOUT_MS
  await acquireDnsLookupSlot(host, lane, deadline)
  const release = releaseDnsLookupSlot
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0) {
    release()
    throw queueTimeout(host)
  }
  return resolveHostAddresses(host, { timeoutMs: remainingMs, onLookupSettled: release })
}

/** Who a lookup is for, and whether it may take a navigation-only slot. */
interface DnsLookupLane {
  requester: DnsRequester
  navigation: boolean
}

/** A lookup with what it needs to ask the session about a proxy when the name does not resolve. */
interface HostLookup extends DnsLookupLane {
  url: string
  session: ProxyResolver
}

/** The local resolver's answers on a network that reaches the internet only through a proxy. */
const NAME_FAILURE_CODES: ReadonlySet<string> = new Set(['ENOTFOUND', 'EAI_AGAIN', 'DNS_TIMEOUT'])
const PROXY_LOOKUP_TIMEOUT_MS = 2_000
/**
 * Proxies Chromium hands the hostname to rather than resolving it itself. SOCKS
 * (v4) and DIRECT resolve locally, which is the lookup that just failed.
 */
const NAME_FORWARDING_PROXIES: ReadonlySet<string> = new Set(['PROXY', 'HTTPS', 'SOCKS5'])

/**
 * Whether the session sends `rawUrl` through a proxy that resolves the name, so
 * Chromium never resolves it here and a name only the proxy knows is reachable
 * the way it is in Chrome. Fails closed on any error or after
 * {@link PROXY_LOOKUP_TIMEOUT_MS}.
 */
async function sendsThroughProxy(rawUrl: string, session: ProxyResolver): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  try {
    // WebSockets take the proxy of their HTTP counterpart.
    const rules = await Promise.race([
      session.resolveProxy(rawUrl.replace(/^ws/i, 'http')),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Proxy lookup timed out')),
          PROXY_LOOKUP_TIMEOUT_MS
        )
      }),
    ])
    const first = rules.split(';')[0]?.trim().split(/\s+/)[0]?.toUpperCase() ?? ''
    return NAME_FORWARDING_PROXIES.has(first)
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

async function resolveHostClass(host: string, lookup: HostLookup): Promise<HostClass> {
  try {
    const { addresses } = await resolveHostAddressesBounded(host, lookup)
    const classes = addresses.map(addressClass)
    if (classes.includes('private')) return 'private'
    return classes.includes('loopback') ? 'loopback' : 'public'
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && NAME_FAILURE_CODES.has(code)) {
      if (await sendsThroughProxy(lookup.url, lookup.session)) return 'public'
    }
    throw error
  }
}

/**
 * Resolved classification per host, reused for a short while so the requests a
 * page load fires at one host share one lookup (concurrent fetches coalesce).
 * Deliberately short: a DNS rebind should not stay authorized past roughly the
 * life of a page view, and bounded because a hostile page can name unlimited
 * hostnames. A failed lookup rejects and is not cached, so a resolver hiccup
 * does not block a host for the rest of the window. A host only a proxy
 * resolves is cached as public, so its page does not wait out the local
 * resolver on every request; keyed by host alone, as every browser session
 * uses the system proxy settings.
 */
const hostClasses = new LRUCache<string, HostClass, HostLookup>({
  max: 256,
  ttl: 30_000,
  fetchMethod: (host, _stale, { context }) => resolveHostClass(host, context),
})

/** Drops every cached host classification. */
export function clearHostVerdictCache(): void {
  hostClasses.clear()
}

/** A host's class; `lookup` is null for a request type that skips resolution. */
async function classifyHost(host: string, lookup: HostLookup | null): Promise<HostClass> {
  if (isIpLiteral(host)) return addressClass(host)
  if (isLoopbackName(host)) return 'loopback'
  if (!lookup) return 'public'
  if (lookup.navigation) {
    // A settled verdict only: joining a page's queued lookup would put the navigation in its line,
    // and writing one would cancel that lookup for the requests waiting on it.
    return hostClasses.get(host) ?? (await resolveHostClass(host, lookup))
  }
  const resolved = await hostClasses.fetch(host, { context: lookup })
  if (!resolved) throw new Error(`No classification for ${host}`)
  return resolved
}

export interface PageRequest {
  resourceType: string
  /** The tab's contents id; requests without one (workers) share a turn. */
  requester?: number
  session: ProxyResolver
  /**
   * The page the request is made for: the initiator's origin, or the tab's top
   * document when there is none. Read only for a request to this machine,
   * which is rare.
   */
  documentUrl: () => string | undefined
}

/**
 * Refusals already logged in the last half minute, so a page polling a blocked
 * host cannot turn every request into a log line.
 */
const loggedRefusals = new LRUCache<string, true>({ max: 256, ttl: 30_000 })

function logRefusal(message: string, host: string, error?: unknown): void {
  const key = `${message}|${host}`
  if (loggedRefusals.has(key)) return
  loggedRefusals.set(key, true)
  logger.warn(message, error === undefined ? { host } : { host, error: getErrorMessage(error) })
}

/**
 * Whether a page is itself served from this machine, so it may talk to it: by
 * a loopback address or a `localhost` name, never by what its name resolves to
 * now — that is the answer a rebinding page controls.
 */
function isLoopbackDocument(documentUrl: string | undefined): boolean {
  const host = documentUrl ? guardHost(documentUrl) : null
  if (!host) return false
  return isIpLiteral(host) ? isLoopbackIp(host) : isLoopbackName(host)
}

/**
 * Network guard for everything a page loads other than its own top document:
 * frames, scripts, fetches, WebSockets and the rest.
 *
 * Blocks private and link-local addresses whether named literally or through
 * DNS — a public hostname whose A record points at an RFC1918 address reaches
 * internal services with no rebinding needed, and `new WebSocket('ws://internal/…')`
 * reads data frames cross-origin because internal servers commonly ignore
 * `Origin`. Loopback is reachable only from a page that is itself on loopback,
 * so a local dev server works in the browser while a public page cannot drive
 * the services on the user's machine (or rebind its own name to them).
 *
 * Fails closed on a resolver error, for the same reason {@link checkAgentUrl}
 * does: an unresolved host cannot be confirmed public, and Chromium resolves
 * independently. A host the session sends through a proxy is the exception,
 * since Chromium then never resolves it here.
 */
export async function isBlockedSubresourceUrl(
  rawUrl: string,
  request: PageRequest
): Promise<boolean> {
  const host = guardHost(rawUrl)
  if (!host) return false
  let hostClass: HostClass
  try {
    hostClass = await classifyHost(
      host,
      LITERAL_ONLY_RESOURCE_TYPES.has(request.resourceType)
        ? null
        : {
            requester: request.requester ?? SHARED_REQUESTER,
            navigation: false,
            url: rawUrl,
            session: request.session,
          }
    )
  } catch (error) {
    logRefusal('Agent subresource host did not resolve; blocking', host, error)
    return true
  }
  if (hostClass === 'private') {
    logRefusal('Blocked agent subresource on a private network', host)
    return true
  }
  if (hostClass === 'loopback' && !isLoopbackDocument(request.documentUrl())) {
    logRefusal('Blocked a page off this machine reaching a local address', host)
    return true
  }
  return false
}
