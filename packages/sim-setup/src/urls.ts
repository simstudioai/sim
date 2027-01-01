import { stripTrailingSlashes } from '@sim/utils/string'
/** Origin the wizard provisions Sim on locally, and the base for its env twins. */
export const APP_URL = 'http://localhost:3000'

/**
 * Where the wizard tells an operator to open Sim.
 *
 * A freshly provisioned deployment has no accounts yet and `/` renders the
 * marketing landing page, so handing over the bare origin leaves the operator
 * hunting for a CTA before they can create the first account. Deep-linking to
 * signup lands them on the one thing they can actually do.
 */
export function signupUrl(appUrl: string = APP_URL): string {
  return `${appUrl}/signup`
}

/**
 * Validates a public Sim origin given on the command line or at a prompt and
 * returns it without a trailing slash. Sim serves from the root of its origin,
 * so a path, query, fragment, or credentials would produce a broken
 * `NEXT_PUBLIC_APP_URL`.
 */
export function parsePublicUrl(input: string): { url: string } | { error: string } {
  let parsed: URL
  try {
    parsed = new URL(input.trim())
  } catch {
    return { error: `"${input}" is not a URL — expected something like https://sim.example.com` }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: `the public URL must use http or https, not ${parsed.protocol}` }
  }
  if (parsed.username || parsed.password) {
    return { error: 'the public URL must not contain credentials' }
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    return { error: 'the public URL must be an origin with no path, like https://sim.example.com' }
  }
  return { url: parsed.origin }
}

/**
 * The public origin an install is configured for, or the local default when
 * unset. A value that is not a bare origin is still what the app runs with, so
 * it is returned as configured rather than replaced.
 */
export function configuredAppUrl(vars: ReadonlyMap<string, string>): string {
  const configured = vars.get('NEXT_PUBLIC_APP_URL')
  if (!configured) return APP_URL
  const parsed = parsePublicUrl(configured)
  return 'url' in parsed ? parsed.url : stripTrailingSlashes(configured.trim())
}
