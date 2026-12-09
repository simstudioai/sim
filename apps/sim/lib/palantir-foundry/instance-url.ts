const SCHEME = /^[a-z][a-z\d+.-]*:\/\//i
/** A colon that does not start a port, as in the typo `https:/host`, which would parse as the host `https`. */
const COLON_WITHOUT_PORT = /^[^/?#]*:(?!\d+(?:[/?#]|$))/

/**
 * Normalizes a Foundry address to its HTTPS origin, the base of both the API
 * (`/api/v2`) and the token endpoint (`/multipass/api`). Accepts a bare hostname or
 * any page URL copied from the browser; the path is dropped because Foundry serves
 * both from the root. Credentials and plain HTTP are refused, since the stored
 * origin later receives the client secret.
 */
export function normalizeFoundryUrl(value: string): string {
  const trimmed = value.trim()
  const hasScheme = SCHEME.test(trimmed)
  const url =
    hasScheme || !COLON_WITHOUT_PORT.test(trimmed)
      ? URL.parse(hasScheme ? trimmed : `https://${trimmed}`)
      : null
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Enter the HTTPS address of your Foundry instance')
  }
  return url.origin
}
