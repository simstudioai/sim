import { jsonResponse } from '@sim/testing/helpers/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mintPaypalServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/paypal'

const FIELDS = { clientId: 'paypal-cid', clientSecret: 'paypal-secret', orgId: '' }

const mockFetch = vi.fn()

describe('mintPaypalServiceAccountToken', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    vi.stubGlobal('fetch', mockFetch)
  })

  it('sends the secret only to the fixed host of the saved environment', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ access_token: 'paypal-access', token_type: 'Bearer', expires_in: 32400 })
    )

    const result = await mintPaypalServiceAccountToken({ ...FIELDS, dataCenter: 'sandbox' })

    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('https://api-m.sandbox.paypal.com/v1/oauth2/token')
    expect(init.redirect).toBe('error')
    expect(init.headers.Authorization).toBe(
      `Basic ${Buffer.from('paypal-cid:paypal-secret').toString('base64')}`
    )
    expect(new URLSearchParams(init.body as string).get('grant_type')).toBe('client_credentials')
    expect(result).toMatchObject({ accessToken: 'paypal-access', domain: 'sandbox' })
  })

  it.each(['api-m.evil.example', 'https://api-m.paypal.com.evil.example', '', undefined])(
    'refuses an environment that is not live or sandbox (%s) before any request',
    async (dataCenter) => {
      await expect(mintPaypalServiceAccountToken({ ...FIELDS, dataCenter })).rejects.toMatchObject({
        code: 'invalid_credentials',
      })
      expect(mockFetch).not.toHaveBeenCalled()
    }
  )

  it('reports a refused client as invalid credentials, not an outage', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(
        { error: 'invalid_client', error_description: 'Client Authentication failed' },
        { status: 401 }
      )
    )

    await expect(
      mintPaypalServiceAccountToken({ ...FIELDS, dataCenter: 'live' })
    ).rejects.toMatchObject({ code: 'invalid_credentials', status: 401 })
    expect(mockFetch.mock.calls[0][0]).toBe('https://api-m.paypal.com/v1/oauth2/token')
  })
})
