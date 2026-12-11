import { afterEach, describe, expect, it, vi } from 'vitest'

async function loadEnv(overrides: Record<string, string | undefined>) {
  vi.resetModules()
  for (const [key, value] of Object.entries(overrides)) vi.stubEnv(key, value)
  return import('@/env')
}

describe('realtime environment', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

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
})
