import { setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, describe, expect, it } from 'vitest'
import { env } from '@/lib/core/config/env'
import { decryptSecret, encryptSecret } from '@/lib/core/security/encryption'

setEnv({
  ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
})

describe('encryptSecret / decryptSecret', () => {
  it('round-trips a secret under the app key', async () => {
    const { encrypted } = await encryptSecret('my-secret-value')
    await expect(decryptSecret(encrypted)).resolves.toEqual({ decrypted: 'my-secret-value' })
  })
})

describe('encryption key validation', () => {
  const originalEncryptionKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

  afterEach(() => {
    ;(env as Record<string, string>).ENCRYPTION_KEY = originalEncryptionKey
  })

  it.each(['', '0123456789abcdef'])('rejects ENCRYPTION_KEY %j', async (key) => {
    ;(env as Record<string, string>).ENCRYPTION_KEY = key
    await expect(encryptSecret('test')).rejects.toThrow(
      'ENCRYPTION_KEY must be set to a 64-character hex string (32 bytes)'
    )
  })
})
