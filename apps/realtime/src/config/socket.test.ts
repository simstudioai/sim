import { afterEach, describe, expect, it, vi } from 'vitest'

async function allowedOrigins(nodeEnv: string) {
  vi.resetModules()
  vi.stubEnv('NODE_ENV', nodeEnv)
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://sim.example.com')
  const { getAllowedOrigins } = await import('@/config/socket')
  return getAllowedOrigins()
}

describe('realtime CORS origins', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('admits only the app and trusted origins in production', async () => {
    expect(await allowedOrigins('production')).toEqual(['https://sim.example.com'])
  })

  it('also admits the localhost dev servers outside production', async () => {
    expect(await allowedOrigins('development')).toEqual(
      expect.arrayContaining(['http://localhost:3000', 'http://localhost:3001'])
    )
  })
})
