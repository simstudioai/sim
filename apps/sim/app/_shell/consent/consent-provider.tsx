'use client'

import type { ReactNode } from 'react'
import { ConsentStoreProvider } from '@/lib/consent/store-provider'
import { TrackingConsentProvider } from '@/lib/consent/tracking-consent'
import { AttributionCookieGuard } from '@/app/_shell/consent/attribution-cookie-guard'
import { GoogleAnalyticsPageViewTracker } from '@/app/_shell/consent/google-analytics-page-view-tracker'
import { RetiredCookieCleanup } from '@/app/_shell/consent/retired-cookie-cleanup'

interface ConsentProviderProps {
  /** The first-visit banner in the mounting root's own design system. */
  banner: ReactNode
  children: ReactNode
}

/**
 * Owns hosted Sim's consent lifecycle across every route. The banner stays off
 * until the resolved jurisdiction policy requires it and then appears on every
 * entry route, including a direct workspace visit. Privacy settings remain the
 * durable control after the initial decision.
 */
export function ConsentProvider({ banner, children }: ConsentProviderProps) {
  return (
    <ConsentStoreProvider>
      <TrackingConsentProvider>
        {children}
        <GoogleAnalyticsPageViewTracker />
        <AttributionCookieGuard />
        <RetiredCookieCleanup />
        {banner}
      </TrackingConsentProvider>
    </ConsentStoreProvider>
  )
}
