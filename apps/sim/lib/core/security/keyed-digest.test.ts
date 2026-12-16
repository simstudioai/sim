/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { storedDigest } from '@/lib/core/security/keyed-digest'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('storedDigest', () => {
  it('is the unkeyed sha256 earlier releases stored while sealing is off or no key is usable', () => {
    vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32))
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'true')
    const sealing = storedDigest('state', 'execution-snapshot')
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'false')
    const off = storedDigest('state', 'execution-snapshot')
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'true')
    vi.stubEnv('ENCRYPTION_KEY', 'not-a-hex-key')
    const badKey = storedDigest('state', 'execution-snapshot')

    expect(sealing.value).not.toBe(sealing.alternate)
    expect(off).toEqual({ value: sealing.alternate, alternate: sealing.value })
    expect(badKey).toEqual({ value: sealing.alternate, alternate: null })
  })
})
