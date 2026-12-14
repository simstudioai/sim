import { describe, expect, it } from 'vitest'
import {
  iruListAuditEventsTool,
  iruListDeviceActivityTool,
  iruListVulnerabilitiesTool,
} from '@/tools/iru'

const AUTH = { accessToken: 'token', domain: 'acme.api.kandji.io' }

/** What Iru might attach to a lock or key event, keyed as its API names each secret. */
const SECRETS = {
  PIN: '496406',
  unlock_pin: 496406,
  UnlockPIN: '496406',
  pin: { value: '496406' },
  removal_passcode: 'pass-code',
  recovery_password: 'AAAAA-BBBBB',
  key: '9A2U-CDK6',
  filevault_recovery_key: '9A2U-CDK6',
  filevaultkey: '9A2U-CDK6',
  user_based_albc: 'A00M6-04XTY',
  bypass_code: 'A00M6-04XTY',
  fileVaultKey: '9A2U-CDK6',
  passCode: 'pass-code',
  wipepin: '496406',
  code: { new: '374732', old: '314402' },
  enrollment_code: { code: '123456', is_active: true },
}
const SAFE = {
  blueprint_name: 'Pinned shipping',
  mapping: 'kept',
  has_passcode: true,
  passcode_removed_at: null,
}
const details = { ...SECRETS, ...SAFE, nested: [{ ...SECRETS, ...SAFE }] }
const kept = { ...SAFE, nested: [SAFE] }

describe('Iru secrets in pass-through fields', () => {
  it('leaves PINs, passcodes, and recovery keys out of device activity', async () => {
    const result = await iruListDeviceActivityTool.transformResponse?.(
      Response.json({ activity: { count: 1, next: null, results: [{ id: 1, details }] } })
    )
    expect(result?.output.activity[0].details).toEqual(kept)
  })

  it('leaves PINs, passcodes, and recovery keys out of audit events', async () => {
    const result = await iruListAuditEventsTool.transformResponse?.(
      Response.json({ next: null, results: [{ id: 'a', new_state: details, metadata: details }] })
    )
    expect(result?.output.events[0]).toMatchObject({ newState: kept, metadata: kept })
    expect(JSON.stringify(result)).not.toMatch(/496406|9A2U|AAAAA|A00M6|pass-code|123456|374732/)
  })
})

describe('Iru numbered pages', () => {
  it.each([
    [undefined, true],
    [2, false],
    [3, false],
  ])('page %j of 100 results in pages of 50 has more: %j', async (page, hasMore) => {
    const result = await iruListVulnerabilitiesTool.transformResponse?.(
      Response.json({ total: 100, results: [] }),
      { ...AUTH, page }
    )
    expect(result?.output).toMatchObject({ count: 100, hasMore })
  })
})
