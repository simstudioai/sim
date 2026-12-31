import {
  getStoredMeasurementPermission,
  subscribeStoredMeasurementPermission,
} from '@/lib/consent/measurement-permission'
import {
  getBrowserTelemetryPreference,
  subscribeBrowserTelemetryPreference,
} from '@/lib/telemetry/browser-preference'

let atPageStart: { preference: boolean; storedMeasurementGrant: boolean } | undefined

/**
 * Records, before hydration, whether telemetry was already permitted when this page started. Only
 * a stored Analytics choice counts: a missing c15t record is not a grant. Any refusal seen later in
 * the page forgets the record, so a grant that follows it is treated as made mid-page.
 */
export function recordPageStartConsent(): void {
  let storedChoice = false
  try {
    storedChoice = window.localStorage.getItem('c15t') !== null
  } catch {}
  atPageStart = {
    preference: getBrowserTelemetryPreference(),
    storedMeasurementGrant: storedChoice && getStoredMeasurementPermission(),
  }
  const unsubscribePreference = subscribeBrowserTelemetryPreference(() => {
    if (!getBrowserTelemetryPreference()) forget()
  })
  const unsubscribeConsent = subscribeStoredMeasurementPermission(() => {
    if (!getStoredMeasurementPermission()) forget()
  })
  function forget(): void {
    forgetPageStartConsent()
    unsubscribePreference()
    unsubscribeConsent()
  }
}

/** Called when a refusal (account setting, cookie choice) is seen before collection starts. */
export function forgetPageStartConsent(): void {
  atPageStart = undefined
}

/** True when the page started with telemetry permitted, so entries recorded before now may be sent. */
export function permittedAtPageStart(consentRequired: boolean): boolean {
  if (!atPageStart) return false
  return atPageStart.preference && (!consentRequired || atPageStart.storedMeasurementGrant)
}
