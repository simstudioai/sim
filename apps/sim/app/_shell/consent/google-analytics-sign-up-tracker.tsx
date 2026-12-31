'use client'

import { useEffect } from 'react'
import { useConsentManager } from '@c15t/nextjs/headless'
import { trackGoogleEvent } from '@/lib/analytics/google'
import { takeExternalSignUpMethod } from '@/lib/analytics/sign-up-marker'
import { useTrackingConsent } from '@/lib/consent/tracking-consent'

/**
 * Reports a sign-up finished at an identity provider, on whichever page the
 * browser returns to. The email form reports its own sign-ups.
 */
export function GoogleAnalyticsSignUpTracker() {
  const { loadedScripts } = useConsentManager()
  const { measurement } = useTrackingConsent()

  useEffect(() => {
    if (!loadedScripts.gtag || !measurement) return
    const method = takeExternalSignUpMethod()
    if (method) trackGoogleEvent('sign_up', { method })
  }, [loadedScripts.gtag, measurement])

  return null
}
