import { normalizeHttpsOrigin } from '@/lib/core/security/input-validation'

/**
 * Normalizes a Looker address to the HTTPS origin its API 4.0 hangs off (`/api/4.0`). Looker
 * serves the API from the root of its API host, on port 443 or, for older instances, port 19999,
 * so a pasted page or API URL reduces to its origin with the port kept. Credentials and plain HTTP
 * are refused, since this origin later receives the client secret and access tokens.
 *
 * @see https://docs.cloud.google.com/looker/docs/admin-panel-platform-api
 */
export function normalizeLookerInstanceUrl(value: string): string {
  return normalizeHttpsOrigin(value, 'Enter the HTTPS address of your Looker instance')
}
