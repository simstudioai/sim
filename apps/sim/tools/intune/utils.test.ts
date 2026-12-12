import { describe, expect, it } from 'vitest'
import type { IntuneWipeOptions } from '@/tools/intune/types'
import {
  buildIntuneActionUrl,
  buildIntuneCollectionUrl,
  buildIntuneResourcePath,
  buildIntuneWipeBody,
} from '@/tools/intune/utils'

const DEVICE_PATH = 'deviceManagement/managedDevices'
const APP_DEVICE_PATH = 'deviceManagement/detectedApps/app-1/managedDevices'

describe('Intune credential destination and pagination', () => {
  it.each([
    'https://attacker.example/v1.0/deviceManagement/managedDevices?$skiptoken=abc',
    'http://graph.microsoft.com/v1.0/deviceManagement/managedDevices?$skiptoken=abc',
    'https://user:password@graph.microsoft.com/v1.0/deviceManagement/managedDevices?$skiptoken=abc',
    'https://graph.microsoft.com/beta/deviceManagement/managedDevices?$skiptoken=abc',
    'https://graph.microsoft.com/v1.0/users?$skiptoken=abc',
    'https://graph.microsoft.com/v1.0/deviceManagement/managedDevices/one?$skiptoken=abc',
    'https://graph.microsoft.com/v1.0/deviceManagement/managedDevices?$skiptoken=abc#ignored',
  ])('rejects unsafe continuation URL %s', (nextLink) => {
    expect(() => buildIntuneCollectionUrl(DEVICE_PATH, { nextLink })).toThrow()
  })

  it('rejects a continuation URL belonging to a different parent resource', () => {
    expect(() =>
      buildIntuneCollectionUrl(APP_DEVICE_PATH, {
        nextLink:
          'https://graph.microsoft.com/v1.0/deviceManagement/detectedApps/app-2/managedDevices?$skiptoken=abc',
      })
    ).toThrow()
  })

  it('preserves the opaque continuation query without adding first-page filters', () => {
    const nextLink =
      'https://graph.microsoft.com/v1.0/deviceManagement/managedDevices?$skiptoken=a%2Bb%3D&$top=25'
    expect(buildIntuneCollectionUrl(DEVICE_PATH, { nextLink, top: 50 })).toBe(nextLink)
  })

  it.each([0, -1, 1001, 2.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid page size %s',
    (top) => {
      expect(() => buildIntuneCollectionUrl(DEVICE_PATH, { top })).toThrow()
    }
  )

  it.each(['.', '..', 'x/y', 'x\\y', '%2e%2e', ''])('rejects path traversal ID %s', (id) => {
    expect(() => buildIntuneResourcePath('deviceManagement/managedDevices', id)).toThrow()
  })
})

describe('Intune disruptive device actions', () => {
  it.each(['rebootNow', 'remoteLock', 'retire', 'wipe'] as const)(
    'requires explicit confirmation for %s',
    (action) => {
      for (const confirmation of [undefined, false, 'true', 1]) {
        expect(() => buildIntuneActionUrl('device-1', action, confirmation)).toThrow(/confirm/i)
      }
      expect(buildIntuneActionUrl('device-1', action, true)).toMatch(
        /https:\/\/graph\.microsoft\.com\/v1\.0\/deviceManagement\/managedDevices\/device-1\//
      )
    }
  )
})

describe('Intune wipe options', () => {
  it('sends no options for the block defaults, so Intune performs a full factory reset', () => {
    const blockDefaults: Record<string, unknown> = {
      keepEnrollmentData: false,
      keepUserData: false,
      persistEsimDataPlan: false,
      macOsUnlockCode: '',
      obliterationBehavior: '',
    }
    expect(buildIntuneWipeBody(blockDefaults as IntuneWipeOptions)).toEqual({})
  })

  it.each(['12345', '1234567', 'abcdef', '12 345'])('rejects macOS recovery PIN %s', (pin) => {
    expect(() => buildIntuneWipeBody({ macOsUnlockCode: pin })).toThrow(/six digits/)
  })

  it.each(['unknownFutureValue', 'obliterate'])('rejects erase behavior %s', (behavior) => {
    expect(() =>
      buildIntuneWipeBody({ obliterationBehavior: behavior } as IntuneWipeOptions)
    ).toThrow(/fallback erase/)
  })
})
