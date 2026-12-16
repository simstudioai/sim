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
    ['missing', undefined],
    ['not hex', 'not-a-hex-key'],
    ['base64', 'q2VjcmV0LWtleS1vZi10aGlydHktdHdvLWJ5dGVzLWxvbmc='],
    ['empty', ''],
  ])(
    'starts with an unusable ENCRYPTION_KEY (%s) and warns once, as the app does',
    async (_, value) => {
      const warn = vi.fn()
      vi.doMock('@sim/logger', () => ({
        createLogger: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
      }))
      try {
        const { env } = await loadEnv({
          ENCRYPTION_KEY: value,
          ENCRYPT_WORKFLOW_SECRETS: undefined,
        })
        expect(env.ENCRYPTION_KEY).toBeUndefined()
        expect(warn).toHaveBeenCalledTimes(1)
        expect(warn.mock.calls[0][0]).toMatch(/ENCRYPTION_KEY/)
      } finally {
        vi.doUnmock('@sim/logger')
      }
    }
  )

  it('keeps a 64-hex ENCRYPTION_KEY', async () => {
    const { env } = await loadEnv({ ENCRYPTION_KEY: 'b'.repeat(64) })
    expect(env.ENCRYPTION_KEY).toBe('b'.repeat(64))
  })
})
