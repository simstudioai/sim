/**
 * The origin posthog-js sends to when `NEXT_PUBLIC_POSTHOG_HOST` names an edge reverse proxy for
 * PostHog, or `undefined` to keep the app's own `/ingest` route. The proxy must serve PostHog's
 * paths at its root, so a value that is unset, unparseable, not http(s) or carries a path is
 * refused rather than half-honoured. The provider and the CSP both read it through here, so the browser is never
 * pointed at an origin the policy blocks.
 *
 * Imported by `lib/core/security/csp.ts`, which next.config loads before `@/` aliases resolve:
 * keep this module free of imports.
 */
export function getPostHogEdgeOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value)
    const isHttp = url.protocol === 'https:' || url.protocol === 'http:'
    return isHttp && url.pathname === '/' ? url.origin : undefined
  } catch {
    return undefined
  }
}
