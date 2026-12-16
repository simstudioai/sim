import { ed25519 } from '@noble/curves/ed25519.js'
import { describe, expect, it } from 'vitest'
import {
  LICENSE_GRACE_DAYS,
  type LicenseClaims,
  signLicenseKey,
  toBase64Url,
  verifyLicenseKey,
} from './license-key'

const secretKey = ed25519.utils.randomSecretKey()
const publicKeys = { test: toBase64Url(ed25519.getPublicKey(secretKey)) }
const DAY_MS = 24 * 60 * 60 * 1000
const expiresAt = new Date('2027-01-31T23:59:59Z')

const claims = (overrides: Partial<LicenseClaims> = {}): LicenseClaims => ({
  kid: 'test',
  id: 'lic_test',
  licensee: 'Acme Inc',
  features: ['sso', 'auditLogs'],
  issuedAt: '2026-11-12T00:00:00.000Z',
  expiresAt: expiresAt.toISOString(),
  ...overrides,
})

const before = new Date(expiresAt.getTime() - DAY_MS)

describe('verifyLicenseKey', () => {
  it('grants exactly the features a key signed with a listed key names', () => {
    const result = verifyLicenseKey(signLicenseKey(claims(), secretKey), publicKeys, before)
    expect(result).toMatchObject({ valid: true, inGrace: false })
    expect(result.valid && result.claims.features).toEqual(['sso', 'auditLogs'])
  })

  it('rejects a key whose features were edited after signing', () => {
    const [prefix, , signature] = signLicenseKey(claims(), secretKey).split('.')
    const forged = toBase64Url(
      new TextEncoder().encode(JSON.stringify(claims({ features: ['sso', 'scim'] })))
    )
    expect(verifyLicenseKey(`${prefix}.${forged}.${signature}`, publicKeys, before)).toEqual({
      valid: false,
      reason: 'bad-signature',
    })
  })

  it('rejects a key signed by a key id the deployment does not list', () => {
    const token = signLicenseKey(claims({ kid: 'retired' }), secretKey)
    expect(verifyLicenseKey(token, publicKeys, before)).toEqual({
      valid: false,
      reason: 'unknown-key',
    })
  })

  it('rejects a key someone else signed under a listed key id', () => {
    const token = signLicenseKey(claims(), ed25519.utils.randomSecretKey())
    expect(verifyLicenseKey(token, publicKeys, before)).toEqual({
      valid: false,
      reason: 'bad-signature',
    })
  })

  it('keeps an expired key working through the grace period, then refuses it', () => {
    const token = signLicenseKey(claims(), secretKey)
    const lastGraceDay = new Date(expiresAt.getTime() + (LICENSE_GRACE_DAYS - 1) * DAY_MS)
    const afterGrace = new Date(expiresAt.getTime() + (LICENSE_GRACE_DAYS + 1) * DAY_MS)
    expect(verifyLicenseKey(token, publicKeys, lastGraceDay)).toMatchObject({
      valid: true,
      inGrace: true,
    })
    expect(verifyLicenseKey(token, publicKeys, afterGrace)).toEqual({
      valid: false,
      reason: 'expired',
    })
  })

  it.each([
    ['another prefix', (token: string) => token.replace('sim_ee_v1', 'sim_ee_v2')],
    ['a missing signature', (token: string) => token.split('.').slice(0, 2).join('.')],
    [
      'a payload that is not JSON',
      () => `sim_ee_v1.${toBase64Url(new TextEncoder().encode('{'))}.AA`,
    ],
  ])('rejects a key with %s as malformed', (_label, mangle) => {
    const token = mangle(signLicenseKey(claims(), secretKey))
    expect(verifyLicenseKey(token, publicKeys, before)).toEqual({
      valid: false,
      reason: 'malformed',
    })
  })

  it('rejects a key that names a feature no license can grant', () => {
    const token = signLicenseKey(
      { ...claims(), features: ['sso', 'billing'] } as unknown as LicenseClaims,
      secretKey
    )
    expect(verifyLicenseKey(token, publicKeys, before)).toEqual({
      valid: false,
      reason: 'malformed',
    })
  })
})
