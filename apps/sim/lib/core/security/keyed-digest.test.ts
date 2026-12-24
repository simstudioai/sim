/**
 * @vitest-environment node
 */
import { sha256Hex } from '@sim/security/hash'
import { describe, expect, it, vi } from 'vitest'
import { storedDigest } from '@/lib/core/security/keyed-digest'

describe('storedDigest', () => {
  it('stores the keyed digest under a usable key and accepts the unkeyed one older rows store', () => {
    vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32))
    const keyed = storedDigest('state', 'execution-snapshot')
    vi.stubEnv('ENCRYPTION_KEY', 'cd'.repeat(32))
    const otherKey = storedDigest('state', 'execution-snapshot')

    expect(keyed.alternate).toBe(sha256Hex('state'))
    expect(keyed.value).not.toBe(keyed.alternate)
    expect(otherKey.value).not.toBe(keyed.value)
  })

  it('stores the unkeyed sha256 with no alternate without a usable key', () => {
    vi.stubEnv('ENCRYPTION_KEY', 'not-a-hex-key')
    expect(storedDigest('state', 'execution-snapshot')).toEqual({
      value: sha256Hex('state'),
      alternate: null,
    })
  })
})
