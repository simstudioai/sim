import { prepareConsentStorage } from '@/lib/consent/storage'
import { recordPageStartConsent } from '@/lib/telemetry/page-start-consent'
import {
  recordRouterTransitionStart,
  type RouterTransitionType,
} from '@/lib/telemetry/router-transitions'
import { dropPendingUrlStateWrites } from '@/lib/url-state'

/** Expire saved choices synchronously before hydration can initialize tracking providers. */
prepareConsentStorage()
recordPageStartConsent()

/**
 * Next.js calls this when a client-side navigation starts: URL-state writes still pending are
 * dropped so none lands over the navigation, and browser telemetry times it.
 */
export function onRouterTransitionStart(_url: string, navigationType: RouterTransitionType): void {
  dropPendingUrlStateWrites()
  recordRouterTransitionStart(navigationType)
}
