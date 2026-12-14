import { describe, expect, it } from 'vitest'
import {
  iruListAuditEventsTool,
  iruListDeviceActivityTool,
  iruListVulnerabilitiesTool,
} from '@/tools/iru'

const AUTH = { accessToken: 'token', domain: 'acme.api.kandji.io' }

/** Names a device secret might sit under on a lock or key event, most as Iru's API spells them. */
const SECRET_NAMES = [
  'PIN',
  'unlock_pin',
  'UnlockPIN',
  'wipepin',
  'removal_passcode',
  'passCode',
  'recovery_password',
  'key',
  'filevault_recovery_key',
  'filevaultkey',
  'fileVaultKey',
  'user_based_albc',
  'bypass_code',
  'code',
]
const HELD = 'held-by-iru'
const SECRETS = {
  ...Object.fromEntries(SECRET_NAMES.map((name) => [name, HELD])),
  pin: 1234,
  enrollment_code: { code: HELD, is_active: true },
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
    expect(JSON.stringify(result)).not.toContain(HELD)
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
