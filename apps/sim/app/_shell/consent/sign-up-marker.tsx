'use client'

import { useEffect } from 'react'
import { markSignUpPending } from '@/lib/analytics/sign-up-marker'
import { getStoredConsentExpiry } from '@/lib/consent/storage'
import { useTrackingConsent } from '@/lib/consent/tracking-consent'

/**
 * Lets a sign-up finished at an identity provider be measured when the browser
 * returns. Mounted by every page that can send the visitor to one.
 */
export function SignUpMarker() {
  const { isResolved, measurement } = useTrackingConsent()

  useEffect(() => {
    if (isResolved && measurement) markSignUpPending(getStoredConsentExpiry())
  }, [isResolved, measurement])

  return null
}
