import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'
import { jamfHandler } from '@/lib/webhooks/providers/jamf'
import type {
  AuthContext,
  EventMatchContext,
  FormatInputContext,
} from '@/lib/webhooks/providers/types'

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

  describe('patch policy completed', () => {
    /** The JSON sample Jamf documents for ComputerPatchPolicyCompleted, trimmed. */
    const sample = {
      webhook: {
        eventTimestamp: 1_765_000_000_000,
        id: 4,
        name: 'Patch completed',
        webhookEvent: 'ComputerPatchPolicyCompleted',
      },
      event: {
        computer: { jssID: 7, deviceName: 'Mac 7', serialNumber: 'C02', managementId: 'm-7' },
        deployedVersion: '12.4.1',
        eventActions: { action: 'Installed' },
        patchPolicyId: 3,
        patchPolicyName: 'Chrome',
        softwareTitleId: 9,
        successful: true,
      },
    }
    const input = async (body: unknown) =>
      (
        await jamfHandler.formatInput?.({
          body,
          webhook: { providerConfig: { triggerId: 'jamf_computer_patch_policy_completed' } },
          workflow: {},
          headers: {},
          requestId: 'request',
        } as unknown as FormatInputContext)
      )?.input

    it('runs only on patch policy completion, not on a plain policy finishing', async () => {
      expect(
        await matches('jamf_computer_patch_policy_completed', 'ComputerPatchPolicyCompleted')
      ).toBe(true)
      expect(await matches('jamf_computer_patch_policy_completed', 'ComputerPolicyFinished')).toBe(
        false
      )
    })

    it('reads the Mac from event.computer and keeps a single action as a list', async () => {
      expect(await input(sample)).toMatchObject({
        eventType: 'ComputerPatchPolicyCompleted',
        deviceId: 7,
        deviceName: 'Mac 7',
        managementId: 'm-7',
        patchPolicyId: 3,
        patchPolicyName: 'Chrome',
        softwareTitleId: 9,
        deployedVersion: '12.4.1',
        successful: true,
        actions: ['Installed'],
      })
    })

    it('keeps several actions in order', async () => {
      const body = {
        ...sample,
        event: { ...sample.event, eventActions: { action: ['Downloaded', 'Installed'] } },
      }
      expect(await input(body)).toMatchObject({ actions: ['Downloaded', 'Installed'] })
    })
  })
})
