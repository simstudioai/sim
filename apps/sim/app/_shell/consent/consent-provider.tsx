'use client'

import type { ReactNode } from 'react'
import { TrackingConsentProvider } from '@/lib/consent/tracking-consent'
import { AttributionCookieGuard } from '@/app/_shell/consent/attribution-cookie-guard'
import { ConsentBanner } from '@/app/_shell/consent/consent-banner'
import { ConsentStoreProvider } from '@/app/_shell/consent/consent-store-provider'
import { GoogleAnalyticsPageViewTracker } from '@/app/_shell/consent/google-analytics-page-view-tracker'
import { GoogleAnalyticsSignUpTracker } from '@/app/_shell/consent/google-analytics-sign-up-tracker'
import { RetiredCookieCleanup } from '@/app/_shell/consent/retired-cookie-cleanup'

interface ConsentProviderProps {
  children: ReactNode
}

/**
 * Owns hosted Sim's consent lifecycle across every route. The banner stays off
 * until the resolved jurisdiction policy requires it and then appears on every
 * entry route, including a direct workspace visit. Privacy settings remain the
 * durable control after the initial decision.
 */
export function ConsentProvider({ children }: ConsentProviderProps) {
  return (
    <ConsentStoreProvider>
      <TrackingConsentProvider>
        {children}
        <GoogleAnalyticsPageViewTracker />
        <GoogleAnalyticsSignUpTracker />
        <AttributionCookieGuard />
        <RetiredCookieCleanup />
        <ConsentBanner />
      </TrackingConsentProvider>
    </ConsentStoreProvider>
  )
}
