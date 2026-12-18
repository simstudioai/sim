import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  decrypt,
  encrypt,
  isSealed,
  SecretDecryptionError,
  type SecretDecryptionFailure,
  seal,
  sealedKeyId,
  sealingKeyId,
  unseal,
} from './encryption'

const KEY = Buffer.from('0'.repeat(64), 'hex')
const CONTEXT = 'account.refresh_token'

describe('encrypt', () => {
  it('produces distinct ciphertexts for the same input', async () => {
    const a = await encrypt('same', KEY)
    const b = await encrypt('same', KEY)
    expect(a.encrypted).not.toBe(b.encrypted)
  })
})

describe('decrypt', () => {
  it('round-trips arbitrary UTF-8 input', async () => {
    const plaintext = 'Hello, !"#$%&\'()*+,-./0123456789:;<=>?@'
    const { encrypted } = await encrypt(plaintext, KEY)
    const { decrypted } = await decrypt(encrypted, KEY)
    expect(decrypted).toBe(plaintext)
  })

  it('throws when ciphertext is tampered', async () => {
    const { encrypted } = await encrypt('original', KEY)
    const parts = encrypted.split(':')
    parts[1] = `deadbeef${parts[1].slice(8)}`
    await expect(decrypt(parts.join(':'), KEY)).rejects.toThrow()
  })

  it('throws when auth tag is tampered', async () => {
    const { encrypted } = await encrypt('original', KEY)
    const parts = encrypted.split(':')
    parts[2] = '0'.repeat(32)
    await expect(decrypt(parts.join(':'), KEY)).rejects.toThrow()
  })

  it('throws when decrypted with a different key', async () => {
    const { encrypted } = await encrypt('original', KEY)
    const otherKey = randomBytes(32)
    await expect(decrypt(encrypted, otherKey)).rejects.toThrow()
  })
})

describe('seal', () => {
  it('uses a fresh nonce each time it seals the same plaintext', () => {
    const nonce = () => seal('refresh-token', KEY, CONTEXT).split(':')[3]
    expect(nonce()).not.toBe(nonce())
  })

  it('opens a stored v1 envelope', () => {
    const stored =
      'enc:v1:9f2ad9ad:055078cff151a66029f6ca54:0856d524ce58b1c0a1e44a2a2f:ffd3a2e6754d88130b23669361eab7ed'
    expect(unseal(stored, KEY, CONTEXT)).toBe('refresh-token')
  })

  it('never leaves the plaintext readable in the envelope', () => {
    const plaintext = 'xoxe-1-plaintext-token'
    const sealed = seal(plaintext, KEY, CONTEXT)
    expect(isSealed(sealed)).toBe(true)
    expect(sealed).not.toContain(plaintext)
    expect(sealed).not.toContain(Buffer.from(plaintext).toString('hex'))
  })
})

describe('unseal', () => {
  it.each(['', 'ya29.a0:with:colons', 'unicode ✓ token'])('round-trips %j', (plaintext) => {
    expect(unseal(seal(plaintext, KEY, CONTEXT), KEY, CONTEXT)).toBe(plaintext)
  })

  it('treats a hex-only or colon-separated raw token as unsealed', () => {
    expect(isSealed('0123456789abcdef0123456789abcdef')).toBe(false)
    expect(isSealed('aa:bb:cc')).toBe(false)
    expect(() => unseal('aa:bb:cc', KEY, CONTEXT)).toThrow()
  })

  it('rejects an envelope moved to a different context', () => {
    expect(() => unseal(seal('token', KEY, CONTEXT), KEY, 'account.access_token')).toThrow()
  })

  it('names the key an envelope was sealed under', () => {
    expect(sealedKeyId(seal('token', KEY, CONTEXT))).toBe(sealingKeyId(KEY))
    expect(sealedKeyId('raw-token')).toBeNull()
  })

  it('rejects an envelope sealed under a different key', () => {
    expect(() => unseal(seal('token', KEY, CONTEXT), randomBytes(32), CONTEXT)).toThrow(
      expect.objectContaining({ reason: 'wrong-key' })
    )
  })

  it('rejects a tampered ciphertext or auth tag', () => {
    const parts = seal('token-value', KEY, CONTEXT).split(':')
    const flip = (hex: string) => `${hex.slice(0, -1)}${hex.endsWith('0') ? '1' : '0'}`
    const ciphertextIndex = parts.length - 2
    const tagIndex = parts.length - 1
    for (const index of [ciphertextIndex, tagIndex]) {
      const tampered = [...parts]
      tampered[index] = flip(tampered[index])
      expect(() => unseal(tampered.join(':'), KEY, CONTEXT)).toThrow()
    }
  })

  it('treats a raw token that only starts like an envelope as unsealed', () => {
    for (const value of ['enc:v1:raw-provider-token', `${seal('token', KEY, CONTEXT)}:extra`]) {
      expect(isSealed(value)).toBe(false)
      expect(() => unseal(value, KEY, CONTEXT)).toThrow(
        expect.objectContaining({ reason: 'malformed' })
      )
    }
  })
})

describe('a secret that does not decrypt', () => {
  const flipLast = (hex: string) => `${hex.slice(0, -1)}${hex.endsWith('0') ? '1' : '0'}`
  const withLastPart = (value: string, last: (part: string) => string) => {
    const parts = value.split(':')
    parts[parts.length - 1] = last(parts[parts.length - 1])
    return parts.join(':')
  }
  const encrypted = async () => (await encrypt('stored-secret', KEY)).encrypted
  const sealed = () => seal('stored-secret', KEY, CONTEXT)

  it.each<[string, () => unknown, SecretDecryptionFailure]>([
    ['decrypt: not iv:ciphertext:authTag', () => decrypt('plain-value', KEY), 'malformed'],
    [
      'decrypt: empty iv',
      async () => decrypt(`:${(await encrypted()).split(':').slice(1).join(':')}`, KEY),
      'malformed',
    ],
    [
      'decrypt: short auth tag',
      async () =>
        decrypt(
          withLastPart(await encrypted(), () => 'ab'),
          KEY
        ),
      'malformed',
    ],
    [
      'decrypt: different key',
      async () => decrypt(await encrypted(), randomBytes(32)),
      'auth-failed',
    ],
    [
      'decrypt: tampered auth tag',
      async () => decrypt(withLastPart(await encrypted(), flipLast), KEY),
      'auth-failed',
    ],
    [
      'decrypt: unusable key',
      async () => decrypt(await encrypted(), Buffer.alloc(16)),
      'key-unavailable',
    ],
    ['unseal: not an envelope', () => unseal('enc:v1:raw', KEY, CONTEXT), 'malformed'],
    ['unseal: different key', () => unseal(sealed(), randomBytes(32), CONTEXT), 'wrong-key'],
    ['unseal: different context', () => unseal(sealed(), KEY, 'account.id_token'), 'auth-failed'],
    [
      'unseal: tampered auth tag',
      () => unseal(withLastPart(sealed(), flipLast), KEY, CONTEXT),
      'auth-failed',
    ],
    ['unseal: unusable key', () => unseal(sealed(), Buffer.alloc(16), CONTEXT), 'key-unavailable'],
  ])('%s fails with the one generic message', async (_, attempt, reason) => {
    const error = await Promise.resolve()
      .then(attempt)
      .catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(SecretDecryptionError)
    expect(error).toMatchObject({ reason, message: 'Stored secret could not be decrypted' })
    expect(String((error as Error).stack)).not.toContain('stored-secret')
  })
})
