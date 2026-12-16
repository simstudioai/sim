import { createCipheriv, createHash } from 'node:crypto'
import { describe, expect, it, type Mock, vi } from 'vitest'
import {
  decryptChromiumValue,
  deriveEncryptionKey,
  readSafeStoragePassword,
} from '@/main/browser-import/chromium-crypto'

/** Produces a blob in the same shape Chrome writes on macOS. */
function encryptV10(plaintext: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20))
  return Buffer.concat([Buffer.from('v10'), cipher.update(plaintext), cipher.final()])
}

const KEY = deriveEncryptionKey('test-safe-storage-password')

describe('decryptChromiumValue', () => {
  it('round-trips a v10 value', () => {
    const encrypted = encryptV10(Buffer.from('session-token-abc'), KEY)
    expect(decryptChromiumValue(encrypted, KEY)).toBe('session-token-abc')
  })

  it('strips a domain hash prefix once it verifies against the host', () => {
    const domain = '.example.com'
    const plaintext = Buffer.concat([
      createHash('sha256').update(domain).digest(),
      Buffer.from('bound-value'),
    ])
    expect(decryptChromiumValue(encryptV10(plaintext, KEY), KEY, { domain })).toBe('bound-value')
  })

  it('leaves values from profiles without domain binding intact', () => {
    // Cutting a fixed 32 bytes would silently corrupt every value written by
    // an older Chrome, so the prefix is only removed when it is really a hash.
    const encrypted = encryptV10(Buffer.from('a'.repeat(40)), KEY)
    expect(decryptChromiumValue(encrypted, KEY, { domain: '.example.com' })).toBe('a'.repeat(40))
  })

  it('rejects a blob that is not a supported scheme', () => {
    expect(decryptChromiumValue(Buffer.from('v20somethingelse'), KEY)).toBeNull()
    expect(decryptChromiumValue(Buffer.alloc(0), KEY)).toBeNull()
    expect(decryptChromiumValue(Buffer.from('v10'), KEY)).toBeNull()
  })

  it('rejects a body that is not a whole number of AES blocks', () => {
    expect(
      decryptChromiumValue(Buffer.concat([Buffer.from('v10'), Buffer.alloc(7)]), KEY)
    ).toBeNull()
  })

  it('does not return plaintext when decrypted with the wrong key', () => {
    const encrypted = encryptV10(Buffer.from('session-token-abc'), KEY)
    expect(decryptChromiumValue(encrypted, deriveEncryptionKey('wrong'))).not.toBe(
      'session-token-abc'
    )
  })
})

type SecurityToolRead = (service: string, account: string) => Promise<string>

describe('readSafeStoragePassword', () => {
  const ARC_ITEM = { service: 'Arc Safe Storage', account: 'Arc' }

  function nativeRuntime(read: Mock) {
    const readWithSecurityTool = vi.fn<SecurityToolRead>().mockResolvedValue('security-password')
    return {
      runtime: { loadNative: () => ({ readGenericPassword: read }), readWithSecurityTool },
      readWithSecurityTool,
    }
  }

  function securityToolRuntime(readWithSecurityTool: Mock<SecurityToolRead>) {
    return {
      loadNative: () => {
        throw new Error("Cannot find module 'keychain.node'")
      },
      readWithSecurityTool,
    }
  }

  it('reads the browser’s own item in-process instead of through the security tool', async () => {
    // Each browser names its own item. Asking for the wrong one would prompt
    // the user about a browser they did not choose.
    const read = vi.fn().mockResolvedValue({ status: 'found', password: 'arc-password' })
    const { runtime, readWithSecurityTool } = nativeRuntime(read)

    await expect(readSafeStoragePassword(ARC_ITEM, runtime)).resolves.toBe('arc-password')
    expect(read).toHaveBeenCalledExactlyOnceWith('Arc Safe Storage', 'Arc')
    expect(readWithSecurityTool).not.toHaveBeenCalled()
  })

  it.each([
    { status: 'denied', code: -128 },
    { status: 'failed', code: -67671 },
  ])(
    'fails closed on a $status read without prompting again through the security tool',
    async (result) => {
      const { runtime, readWithSecurityTool } = nativeRuntime(vi.fn().mockResolvedValue(result))

      await expect(readSafeStoragePassword(ARC_ITEM, runtime)).resolves.toBeNull()
      expect(readWithSecurityTool).not.toHaveBeenCalled()
    }
  )

  it('tells a missing item apart from a refused prompt, so the user is not sent to retry', async () => {
    const { runtime } = nativeRuntime(
      vi.fn().mockResolvedValue({ status: 'missing', code: -25300 })
    )
    await expect(readSafeStoragePassword(ARC_ITEM, runtime)).rejects.toMatchObject({
      code: 'keychain-item-missing',
    })
  })

  it('fails closed when the native read itself throws', async () => {
    const { runtime, readWithSecurityTool } = nativeRuntime(
      vi.fn().mockRejectedValue(new Error('cancelled'))
    )
    await expect(readSafeStoragePassword(ARC_ITEM, runtime)).resolves.toBeNull()
    expect(readWithSecurityTool).not.toHaveBeenCalled()
  })

  it('fails closed instead of hanging when the native read never settles', async () => {
    vi.useFakeTimers()
    try {
      const { runtime, readWithSecurityTool } = nativeRuntime(
        vi.fn().mockReturnValue(new Promise(() => {}))
      )
      const password = readSafeStoragePassword(ARC_ITEM, runtime)
      await vi.advanceTimersByTimeAsync(120_000)
      await expect(password).resolves.toBeNull()
      expect(readWithSecurityTool).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats an empty password as unavailable', async () => {
    const { runtime } = nativeRuntime(
      vi.fn().mockResolvedValue({ status: 'found', password: '  ' })
    )
    await expect(readSafeStoragePassword(ARC_ITEM, runtime)).resolves.toBeNull()
  })

  it('falls back to the security tool only when the native addon cannot load', async () => {
    const readWithSecurityTool = vi.fn<SecurityToolRead>().mockResolvedValue('arc-password\n')
    await expect(
      readSafeStoragePassword(ARC_ITEM, securityToolRuntime(readWithSecurityTool))
    ).resolves.toBe('arc-password')
    expect(readWithSecurityTool).toHaveBeenCalledExactlyOnceWith('Arc Safe Storage', 'Arc')
  })

  it('falls back when the addon loads without the expected interface', async () => {
    const readWithSecurityTool = vi.fn<SecurityToolRead>().mockResolvedValue('arc-password')
    await expect(
      readSafeStoragePassword(ARC_ITEM, { loadNative: () => ({}), readWithSecurityTool })
    ).resolves.toBe('arc-password')
  })

  it('keeps the security tool’s missing-item and denial meanings on the fallback path', async () => {
    // `security` exits with the low byte of errSecItemNotFound (-25300).
    const missing = vi
      .fn<SecurityToolRead>()
      .mockRejectedValue(Object.assign(new Error('not found'), { code: 44 }))
    await expect(
      readSafeStoragePassword(ARC_ITEM, securityToolRuntime(missing))
    ).rejects.toMatchObject({ code: 'keychain-item-missing' })

    const denied = vi.fn<SecurityToolRead>().mockRejectedValue(new Error('User denied access'))
    await expect(readSafeStoragePassword(ARC_ITEM, securityToolRuntime(denied))).resolves.toBeNull()
  })
})
