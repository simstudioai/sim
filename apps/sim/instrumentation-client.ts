import { prepareConsentStorage } from '@/lib/consent/storage'
import { recordPageStartConsent } from '@/lib/telemetry/page-start-consent'
import {
  type RouterTransitionType,
  recordRouterTransitionStart,
} from '@/lib/telemetry/router-transitions'

/** Expire saved choices synchronously before hydration can initialize tracking providers. */
prepareConsentStorage()
recordPageStartConsent()

/** Next.js calls this when a client-side navigation starts; browser telemetry times it. */
export function onRouterTransitionStart(_url: string, navigationType: RouterTransitionType): void {
  recordRouterTransitionStart(navigationType)
}
