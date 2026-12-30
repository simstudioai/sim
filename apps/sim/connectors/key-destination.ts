import type { ConnectorKeyDestination } from '@/connectors/types'

/** The origin a configured address names; one that does not parse stands for itself. */
export function configuredOrigin(value: unknown, defaultHost = ''): string {
  const address = (typeof value === 'string' && value.trim()) || defaultHost
  const url = /^https?:\/\//i.test(address) ? address : `https://${address}`
  return URL.canParse(url) ? new URL(url).origin : address
}

/** {@link configuredOrigin} for connectors that ignore a typed scheme and always use HTTPS. */
export function configuredHttpsOrigin(value: unknown, defaultHost: string): string {
  const host = typeof value === 'string' ? value.trim().replace(/^https?:\/\//i, '') : ''
  return configuredOrigin(host, defaultHost)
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
