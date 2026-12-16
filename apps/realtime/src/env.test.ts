import { describe, expect, it, vi } from 'vitest'

async function loadEnv(overrides: Record<string, string | undefined>) {
  vi.resetModules()
  for (const [key, value] of Object.entries(overrides)) vi.stubEnv(key, value)
  return import('@/env')
}

describe('realtime environment', () => {
  it('refuses a rediss:// IP REDIS_URL without REDIS_TLS_SERVERNAME, as the app does', async () => {
    await expect(
      loadEnv({ REDIS_URL: 'rediss://10.0.0.5:6379', REDIS_TLS_SERVERNAME: undefined })
    ).rejects.toThrow(/REDIS_TLS_SERVERNAME/)
  })

  it('refuses a REDIS_URL that is not redis:// or rediss://', async () => {
    await expect(loadEnv({ REDIS_URL: 'http://cache.internal:6379' })).rejects.toThrow(
      /redis:\/\/ or rediss:\/\//
    )
  })

  it('accepts a rediss:// IP REDIS_URL with REDIS_TLS_SERVERNAME', async () => {
    const { env } = await loadEnv({
      REDIS_URL: 'rediss://10.0.0.5:6379',
      REDIS_TLS_SERVERNAME: 'cache.example.com',
    })
    expect(env.REDIS_TLS_SERVERNAME).toBe('cache.example.com')
  })

  it.each([
    ['not hex', 'not-a-hex-key'],
    ['base64', 'q2VjcmV0LWtleS1vZi10aGlydHktdHdvLWJ5dGVzLWxvbmc='],
    ['a trailing newline', `${'a'.repeat(64)}\n`],
    ['empty', ''],
  ])('starts with a malformed ENCRYPTION_KEY (%s), treating it as unusable', async (_, value) => {
    const { env } = await loadEnv({ ENCRYPTION_KEY: value })
    expect(env.ENCRYPTION_KEY).toBeUndefined()
  })

  it('keeps a 64-hex ENCRYPTION_KEY', async () => {
    const { env } = await loadEnv({ ENCRYPTION_KEY: 'b'.repeat(64) })
    expect(env.ENCRYPTION_KEY).toBe('b'.repeat(64))
  })
})
