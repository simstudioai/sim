import { ed25519 } from '@noble/curves/ed25519.js'
import { signLicenseKey } from '@sim/deployment-config/ee/license-key'
import { describe, expect, it, vi } from 'vitest'

const { secretKey, publicKey } = vi.hoisted(() => {
  const { ed25519: curve } =
    require('@noble/curves/ed25519.js') as typeof import('@noble/curves/ed25519.js')
  const key = curve.utils.randomSecretKey()
  return { secretKey: key, publicKey: curve.getPublicKey(key) }
})

vi.mock('@sim/deployment-config/ee/license-public-keys', () => ({
  LICENSE_PUBLIC_KEYS: { test: Buffer.from(publicKey).toString('base64url') },
}))
vi.unmock('@/lib/core/config/env')
vi.unmock('@/lib/core/config/env-flags')

const licenseKey = (features: ('sso' | 'auditLogs')[]) =>
  signLicenseKey(
    {
      kid: 'test',
      id: 'lic_test',
      licensee: 'Acme Inc',
      features,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    },
    secretKey
  )

/** env-flags resolves every flag once at load, so each deployment gets a fresh module. */
async function selfHosted(env: Record<string, string>) {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://self-hosted.example')
  vi.stubEnv('ENTERPRISE_ENABLED', 'true')
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
  return import('@/lib/core/config/env-flags')
}

describe('self-hosted enterprise licensing', () => {
  it('keeps licensed features off without a key, even with ENTERPRISE_ENABLED and their own flag', async () => {
    const flags = await selfHosted({ SSO_ENABLED: 'true' })
    expect(flags.isSsoEnabled).toBe(false)
    expect(flags.isAuditLogsEnabled).toBe(false)
  })

  it('turns on only the features the key grants', async () => {
    const flags = await selfHosted({ SIM_LICENSE_KEY: licenseKey(['sso']) })
    expect(flags.isSsoEnabled).toBe(true)
    expect(flags.isAuditLogsEnabled).toBe(false)
  })

  it('lets a feature flag switch a licensed feature off', async () => {
    const flags = await selfHosted({ SIM_LICENSE_KEY: licenseKey(['sso']), SSO_ENABLED: 'false' })
    expect(flags.isSsoEnabled).toBe(false)
  })

  it('ignores a key signed by anyone but Sim', async () => {
    const forged = signLicenseKey(
      {
        kid: 'test',
        id: 'lic_forged',
        licensee: 'Acme Inc',
        features: ['sso'],
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      ed25519.utils.randomSecretKey()
    )
    const flags = await selfHosted({ SIM_LICENSE_KEY: forged })
    expect(flags.isSsoEnabled).toBe(false)
    const { deploymentLicense } = await import('@/lib/core/config/deployment-license')
    expect(deploymentLicense).toEqual({ valid: false, reason: 'bad-signature' })
  })

  it('leaves the free features on ENTERPRISE_ENABLED', async () => {
    const flags = await selfHosted({})
    expect(flags.isForkingEnabled).toBe(true)
  })
})
