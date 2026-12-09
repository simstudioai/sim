import { useSyncExternalStore } from 'react'
import type { PostHog } from 'posthog-js'
import { getConsentedPostHogClient, subscribePostHogClient } from '@/lib/posthog/client'

const getServerSnapshot = (): PostHog | null => null

/**
 * The consented PostHog client, or `null` until consent and initialization settle and after
 * consent is withdrawn. Reads the client `PostHogProvider` publishes rather than
 * `posthog-js/react`'s context, so capturing events never puts `posthog-js` in a route's
 * initial JavaScript: the provider loads it on demand once analytics may run.
 */
export function usePostHog(): PostHog | null {
  return useSyncExternalStore(subscribePostHogClient, getConsentedPostHogClient, getServerSnapshot)
}
