import type { BrowserNavigationRefusal, BrowserPageIssue } from '@sim/browser-protocol'
import { createLogger } from '@sim/logger'
import { net, type OnBeforeRequestListenerDetails, type WebContents } from 'electron'
import { agentAppOrigin, routeAgentNavigation } from '@/main/browser-agent/registry'
import {
  checkAgentUrl,
  isBlockedSubresourceUrl,
  type ProxyResolver,
  type UrlGuardRefusal,
} from '@/main/browser-agent/url-guard'
import { agentSecrets } from '@/main/browser-credentials/agent-secrets'
import { isAppOrigin } from '@/main/navigation'

const logger = createLogger('BrowserRequestPolicy')
type BrowserRequest = Pick<
  OnBeforeRequestListenerDetails,
  'url' | 'resourceType' | 'webContents' | 'webContentsId' | 'initiatorOrigin' | 'method'
>

/**
 * Chromium's bundled PDF viewer and the shared UI resources it loads. Both are packaged local
 * resources rather than network requests, and Chromium never lets web content load them, so the
 * network guard, which admits only http(s), would otherwise block every PDF from rendering.
 */
const PDF_VIEWER_RESOURCE_PREFIXES = [
  'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/',
  'chrome://resources/',
] as const

/** Web subresources include WebSocket connections and page-created data/blob assets. */
const SUBRESOURCE_PROTOCOLS: ReadonlySet<string> = new Set([
  'http:',
  'https:',
  'ws:',
  'wss:',
  'data:',
  'blob:',
])

const ERR_BLOCKED_BY_CLIENT = -20
const NAME_NOT_RESOLVED = { code: -105, description: 'ERR_NAME_NOT_RESOLVED' }
const INTERNET_DISCONNECTED = { code: -106, description: 'ERR_INTERNET_DISCONNECTED' }

type Refusal = BrowserNavigationRefusal | UrlGuardRefusal
type LoadErrorIssue = Extract<BrowserPageIssue, { kind: 'load-error' }>

/**
 * Why the latest top-level load in each tab was refused here. Chromium reports
 * every refusal as ERR_BLOCKED_BY_CLIENT, which alone reads as a network fault.
 * The URL is kept redacted, the form the load-failure recorder reports.
 */
const refusedNavigations = new WeakMap<WebContents, { url: string; refusal: Refusal }>()

function noteRefusedNavigation(details: BrowserRequest, refusal: Refusal): void {
  const contents = details.webContents
  if (details.resourceType !== 'mainFrame' || !contents) return
  refusedNavigations.set(contents, { url: agentSecrets.redact(details.url, contents), refusal })
}

/**
 * Restates a top-level load refused by this policy as what stopped it: a host
 * that does not resolve reads as Chromium's own DNS or offline failure, and a
 * refusal of Sim's own carries its reason. Any other failure is returned as is.
 */
export function explainRefusedNavigation(
  contents: WebContents,
  issue: LoadErrorIssue
): LoadErrorIssue {
  if (issue.code !== ERR_BLOCKED_BY_CLIENT) return issue
  const refused = refusedNavigations.get(contents)
  if (refused?.url !== issue.url) return issue
  refusedNavigations.delete(contents)
  if (refused.refusal !== 'unresolved') return { ...issue, refusal: refused.refusal }
  return { ...issue, ...(net.isOnline() ? NAME_NOT_RESOLVED : INTERNET_DISCONNECTED) }
}

/**
 * The same network guard applies to isolated and authenticated browser views.
 * `session` is the one the request goes out through.
 */
export async function allowBrowserRequest(
  details: BrowserRequest,
  session: ProxyResolver
): Promise<boolean> {
  if (details.resourceType === 'mainFrame' && details.webContents) {
    refusedNavigations.delete(details.webContents)
  }
  // A form, redirect, beacon or script on the page the agent filled that would send the password
  // in an address never makes the request, so it reaches no server log. A popup carrying it is
  // denied where it opens.
  if (agentSecrets.watches(details.webContents) && agentSecrets.contains(details.url)) {
    logger.warn('Refused a request that carried a password the agent filled', {
      resourceType: details.resourceType,
    })
    noteRefusedNavigation(details, 'password-in-address')
    return false
  }
  if (PDF_VIEWER_RESOURCE_PREFIXES.some((prefix) => details.url.startsWith(prefix))) return true
  if (
    details.resourceType === 'mainFrame' &&
    details.webContents &&
    routeAgentNavigation(details.webContents, details.url, details.method)
  ) {
    // Only a GET moves to the other session; a form or redirect that must keep its body is refused.
    if (details.method !== 'GET') noteRefusedNavigation(details, 'cross-session-form')
    return false
  }
  const appOrigin = details.webContents && agentAppOrigin(details.webContents)
  if (appOrigin && details.resourceType === 'mainFrame' && !isAppOrigin(details.url, appOrigin)) {
    return false
  }
  if (details.resourceType === 'mainFrame') {
    const guard = await checkAgentUrl(details.url, {
      requester: details.webContentsId,
      session,
    })
    if (guard.refusal) noteRefusedNavigation(details, guard.refusal)
    return guard.ok
  }
  let protocol: string
  try {
    protocol = new URL(details.url).protocol
  } catch {
    return false
  }
  const allowedProtocol =
    details.resourceType === 'subFrame'
      ? protocol === 'http:' || protocol === 'https:'
      : SUBRESOURCE_PROTOCOLS.has(protocol)
  if (!allowedProtocol) return false
  const contents = details.webContents
  return !(await isBlockedSubresourceUrl(details.url, {
    resourceType: details.resourceType,
    requester: details.webContentsId,
    session,
    // Whoever made the request, so a public frame inside a local page stays public; the tab's
    // document only when Chromium names no initiator.
    documentUrl: () =>
      details.initiatorOrigin ||
      (contents && !contents.isDestroyed() ? contents.getURL() : undefined),
  }))
}

/** A loader may disappear while DNS resolves; answer once without an unhandled rejection. */
export function handleBrowserRequest(
  details: BrowserRequest,
  session: ProxyResolver,
  callback: (response: { cancel: boolean }) => void
): void {
  const finish = (allowed: boolean) => {
    try {
      callback({ cancel: !allowed })
    } catch {
      logger.warn('Browser request ended before its guard completed')
    }
  }
  void allowBrowserRequest(details, session).then(finish, () => finish(false))
}
