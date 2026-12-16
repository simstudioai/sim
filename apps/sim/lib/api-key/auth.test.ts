/**
 * Tests for API key storage-format and length validation.
 */

import { randomBytes } from 'crypto'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'

const cryptoMock = vi.hoisted(() => ({
  isEncryptedApiKeyFormat: (key: string) => key.startsWith('sk-sim-'),
  isLegacyApiKeyFormat: (key: string) => key.startsWith('sim_') && !key.startsWith('sk-sim-'),
  generateApiKey: () => `sim_${randomBytes(24).toString('base64url')}`,
  generateEncryptedApiKey: () => `sk-sim-${randomBytes(24).toString('base64url')}`,
  encryptApiKey: async (apiKey: string) => ({
    encrypted: `mock-iv:${Buffer.from(apiKey).toString('hex')}:mock-tag`,
    iv: 'mock-iv',
  }),
  decryptApiKey: async (encryptedValue: string) => {
    if (!encryptedValue.includes(':') || encryptedValue.split(':').length !== 3) {
      return { decrypted: encryptedValue }
    }
    const parts = encryptedValue.split(':')
    const hexPart = parts[1]
    return { decrypted: Buffer.from(hexPart, 'hex').toString('utf8') }
  },
}))

vi.mock('@/lib/api-key/crypto', () => cryptoMock)

import { createApiKey, isEncryptedKey } from '@/lib/api-key/auth'

describe('isEncryptedKey', () => {
  it('detects only the three-part iv:encrypted:authTag storage format', () => {
    expect(isEncryptedKey('iv:data:tag')).toBe(true)
    expect(isEncryptedKey('sim_abcdef123456')).toBe(false)
    expect(isEncryptedKey('part1:part2')).toBe(false)
    expect(isEncryptedKey('a:b:c:d')).toBe(false)
  })
})

describe('createApiKey', () => {
  afterEach(resetEnvMock)

  it('issues a plain-format key when API_ENCRYPTION_KEY is set but empty, as Compose passes it', async () => {
    setEnv({ API_ENCRYPTION_KEY: '' })
    const { key } = await createApiKey(false)
    expect(key.startsWith('sim_')).toBe(true)
  })

  it('issues a plain-format key when API_ENCRYPTION_KEY is only whitespace', async () => {
    setEnv({ API_ENCRYPTION_KEY: '  ' })
    const { key } = await createApiKey(false)
    expect(key.startsWith('sim_')).toBe(true)
  })

  it('issues an encrypted-format key when API_ENCRYPTION_KEY is set', async () => {
    setEnv({ API_ENCRYPTION_KEY: 'a'.repeat(64) })
    const { key } = await createApiKey(false)
    expect(key.startsWith('sk-sim-')).toBe(true)
  })
})
