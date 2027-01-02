import { stripTrailingSlashes } from '@sim/utils/string'
import type { ConnectorKeyDestination } from '@/connectors/types'

/** A configured address as a URL, or as typed when it does not parse. */
function parseConfiguredAddress(value: unknown, defaultHost: string): URL | string {
  const address = (typeof value === 'string' && value.trim()) || defaultHost
  const url = /^https?:\/\//i.test(address) ? address : `https://${address}`
  return URL.canParse(url) ? new URL(url) : address
}

/** The origin a configured address names; one that does not parse stands for itself. */
export function configuredOrigin(value: unknown, defaultHost = ''): string {
  const address = parseConfiguredAddress(value, defaultHost)
  return typeof address === 'string' ? address : address.origin
}

/** {@link configuredOrigin} plus the path, for services whose installs can share a host under different paths. */
export function configuredBaseUrl(value: unknown, defaultHost = ''): string {
  const address = parseConfiguredAddress(value, defaultHost)
  return typeof address === 'string'
    ? address
    : stripTrailingSlashes(`${address.origin}${address.pathname}`)
}

/** {@link configuredOrigin} for connectors that ignore a typed scheme and always use HTTPS. */
export function configuredHttpsOrigin(value: unknown, defaultHost: string): string {
  const host = typeof value === 'string' ? value.trim().replace(/^https?:\/\//i, '') : ''
  return configuredOrigin(stripTrailingSlashes(host), defaultHost)
}

/**
 * Whether a configuration change would send the connector's stored key to a different server.
 * The key belongs to the server it was saved for: people who can edit a source cannot read its
 * key, so pointing the source at a server of their own must not hand it to them.
 */
export function changesKeyDestination(
  destination: ConnectorKeyDestination | undefined,
  storedConfig: Record<string, unknown>,
  nextConfig: Record<string, unknown>
): boolean {
  return typeof destination === 'function' && destination(storedConfig) !== destination(nextConfig)
}
