/**
 * The user-agent client hints Chromium sends on every request, which Electron leaves off.
 *
 * Chromium adds `Sec-CH-UA`, `Sec-CH-UA-Mobile` and `Sec-CH-UA-Platform` to navigations through
 * the browser context's `ClientHintsControllerDelegate`, and Electron's is null
 * (electron/electron#34762), so no page, frame or worker navigation carries them, while
 * `navigator.userAgentData` and renderer subresources do. Bot-protection services read a Chromium
 * user agent without its hints, or with hints that disagree, as a bot.
 *
 * The values are the ones Chromium's `embedder_support::GetUserAgentMetadata` gives every
 * Electron page in `navigator.userAgentData`: the "Chromium" brand at the running major version
 * beside its GREASE brand, the platform, and mobile false. Never another browser's brand.
 * High-entropy hints are left to Chromium, which answers `getHighEntropyValues` itself.
 */
import type { OnBeforeSendHeadersListenerDetails, Session } from 'electron'
import { isPotentiallyTrustworthyUrl } from '@/main/navigation'

/** Chromium's GREASE characters and versions, in its order (`GetGreasedUserAgentBrandVersion`). */
const GREASE_CHARACTERS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'] as const
const GREASE_VERSIONS = ['8', '99', '24'] as const

const PLATFORMS: Readonly<Record<string, string>> = {
  darwin: 'macOS',
  win32: 'Windows',
  linux: 'Linux',
}

interface Brand {
  brand: string
  version: string
}

/**
 * Chromium's brand list for an unbranded build: its GREASE brand and "Chromium", both seeded by
 * the major version and ordered by its two-entry permutation (`GenerateBrandVersionList`).
 */
function chromiumBrands(major: number): Brand[] {
  const grease = {
    brand: `Not${GREASE_CHARACTERS[major % GREASE_CHARACTERS.length]}A${GREASE_CHARACTERS[(major + 1) % GREASE_CHARACTERS.length]}Brand`,
    version: GREASE_VERSIONS[major % GREASE_VERSIONS.length],
  }
  const chromium = { brand: 'Chromium', version: String(major) }
  return major % 2 === 0 ? [grease, chromium] : [chromium, grease]
}

/** The low-entropy hints for a Chromium version (`process.versions.chrome`) on a platform. */
export function lowEntropyClientHints(
  chromeVersion: string,
  platform: NodeJS.Platform
): Record<string, string> {
  const major = Number.parseInt(chromeVersion, 10)
  return {
    'sec-ch-ua': chromiumBrands(major)
      .map(({ brand, version }) => `"${brand}";v="${version}"`)
      .join(', '),
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': `"${PLATFORMS[platform] ?? ''}"`,
  }
}

/** The parts of an `onBeforeSendHeaders` request the hints depend on. */
type HintedRequest = Pick<
  OnBeforeSendHeadersListenerDetails,
  'url' | 'resourceType' | 'requestHeaders'
>

/**
 * Chromium sends client hints only to potentially trustworthy URLs, and never on a WebSocket
 * handshake, which Blink opens without its fetch layer.
 */
function acceptsClientHints({ url, resourceType }: HintedRequest): boolean {
  if (resourceType === 'webSocket') return false
  try {
    return isPotentiallyTrustworthyUrl(new URL(url))
  } catch {
    return false
  }
}

let processHints: [string, string][] | undefined

/**
 * The request's headers with any low-entropy hint Chromium did not add itself, or the same object
 * when none is missing. A hint the request already carries is kept, so Chromium stays the
 * authority wherever it does send them. One divergence: a request Chromium deliberately sent
 * without them, such as one from a third-party frame or subresource under a `ch-ua`
 * Permissions-Policy, gets them here anyway.
 */
export function withClientHints(request: HintedRequest): Record<string, string> {
  const { requestHeaders } = request
  if (!acceptsClientHints(request)) return requestHeaders
  processHints ??= Object.entries(lowEntropyClientHints(process.versions.chrome, process.platform))
  const present = Object.keys(requestHeaders).map((name) => name.toLowerCase())
  const missing = processHints.filter(([name]) => !present.includes(name))
  return missing.length === 0
    ? requestHeaders
    : { ...requestHeaders, ...Object.fromEntries(missing) }
}

/**
 * Adds the hints to every request in `ses`. It takes the session's single `onBeforeSendHeaders`
 * slot, so a session with another consumer calls {@link withClientHints} from that one instead.
 */
export function attachClientHints(ses: Session): void {
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const requestHeaders = withClientHints(details)
    callback(requestHeaders === details.requestHeaders ? {} : { requestHeaders })
  })
}
