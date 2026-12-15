import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'
import { jamfHandler } from '@/lib/webhooks/providers/jamf'
import type { AuthContext, EventMatchContext } from '@/lib/webhooks/providers/types'

async function authStatus(
  headers: Record<string, string>,
  providerConfig: Record<string, unknown>
): Promise<number | null> {
  const context: AuthContext = {
    request: new NextRequest('https://sim.test/webhook', { method: 'POST', headers }),
    rawBody: '{}',
    requestId: 'request',
    providerConfig,
    webhook: {},
    workflow: {},
  }
  return (await jamfHandler.verifyAuth?.(context))?.status ?? null
}

function matches(triggerId: string, webhookEvent: string) {
  const context: EventMatchContext = {
    request: new NextRequest('https://sim.test/webhook'),
    requestId: 'request',
    providerConfig: { triggerId },
    webhook: {},
    workflow: {},
    body: { webhook: { webhookEvent }, event: {} },
  }
  return jamfHandler.matchEvent?.(context)
}

describe('Jamf webhooks', () => {
  it('accepts only the configured secret', async () => {
    const config = { webhookSecret: 'correct' }
    expect(await authStatus({ 'x-sim-webhook-secret': 'correct' }, config)).toBeNull()
    expect(await authStatus({ 'x-sim-webhook-secret': 'wrong' }, config)).toBe(401)
    expect(await authStatus({}, config)).toBe(401)
    expect(await authStatus({ 'x-sim-webhook-secret': '' }, { webhookSecret: ' ' })).toBe(401)
    expect(await authStatus({ authorization: 'Bearer correct' }, config)).toBeNull()
    expect(await authStatus({ authorization: 'Bearer wrong' }, config)).toBe(401)
  })

  it('matches a secret typed with stray spaces on either side', async () => {
    expect(
      await authStatus({ authorization: 'Bearer  correct ' }, { webhookSecret: 'correct' })
    ).toBeNull()
    expect(
      await authStatus({ 'x-sim-webhook-secret': 'correct' }, { webhookSecret: ' correct ' })
    ).toBeNull()
  })

  it('runs an unenrollment trigger whichever way Jamf capitalizes the event', async () => {
    expect(await matches('jamf_mobile_device_unenrolled', 'MobileDeviceUnEnrolled')).toBe(true)
    expect(await matches('jamf_mobile_device_unenrolled', 'MobileDeviceUnenrolled')).toBe(true)
    expect(await matches('jamf_mobile_device_unenrolled', 'MobileDeviceEnrolled')).toBe(false)
  })

  it('never runs on a SCEP challenge, which carries a password', async () => {
    expect(await matches('jamf_webhook', 'SCEPChallenge')).toBe(false)
    expect(await matches('jamf_webhook', 'ComputerAdded')).toBe(true)
  })
})
