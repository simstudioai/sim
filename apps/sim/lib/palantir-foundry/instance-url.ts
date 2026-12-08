const SCHEME = /^[a-z][a-z\d+.-]*:\/\//i

/**
 * Normalizes a Foundry address to its HTTPS origin, the base of both the API
 * (`/api/v2`) and the token endpoint (`/multipass/api`). Accepts a bare hostname or
 * any page URL copied from the browser; the path is dropped because Foundry serves
 * both from the root. Credentials and plain HTTP are refused, since the stored
 * origin later receives the client secret.
 */
export function normalizeFoundryUrl(value: string): string {
  const trimmed = value.trim()
  const url = URL.parse(SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`)
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Enter the HTTPS address of your Foundry instance')
  }
  return url.origin
}
