import { jsonResponse } from '@sim/testing/helpers/http'
import { inputValidationMock } from '@sim/testing/mocks/input-validation.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import { validateBrowserlessServiceAccount } from '@/lib/credentials/token-service-accounts/validators/token-checks'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Browserless saved API token verification', () => {
  it('accepts a token the scraper catalog answers with 200', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([]))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      validateBrowserlessServiceAccount({ apiToken: 'bl_valid', domain: 'lon' })
    ).resolves.toMatchObject({ displayName: 'Browserless (lon)' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://production-lon.browserless.io/scrapers')
    expect(String(url)).not.toContain('bl_valid')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer bl_valid')
  })

  it('rejects a token Browserless answers with 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Unauthorized', { status: 401 })))

    await expect(
      validateBrowserlessServiceAccount({ apiToken: 'bl_unknown' })
    ).rejects.toMatchObject({ code: 'invalid_credentials' })
  })
})
