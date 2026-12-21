import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import { requestZoomInfo } from '@/lib/internal/zoominfo/client'

const { mockSecureFetchWithValidation } = inputValidationMockFns
const REQUEST = { path: '/data/v1/companies/search', method: 'POST' as const, body: {} }

describe('ZoomInfo requests', () => {
  beforeEach(() => {
    mockSecureFetchWithValidation.mockReset()
  })

  it("sends a saved credential's token to the API without a token exchange", async () => {
    mockSecureFetchWithValidation.mockResolvedValue(Response.json({ data: [] }))

    await expect(
      requestZoomInfo({ ...REQUEST, accessToken: 'minted-token' }, 'request-1')
    ).resolves.toEqual({ status: 200, data: { data: [] } })

    expect(mockSecureFetchWithValidation).toHaveBeenCalledTimes(1)
    const [url, options] = mockSecureFetchWithValidation.mock.calls[0]
    expect(url).toBe('https://api.zoominfo.com/gtm/data/v1/companies/search')
    expect(options).toMatchObject({ maxRedirects: 0 })
    expect(options.headers.Authorization).toBe('Bearer minted-token')
  })

  it('negotiates JSON:API with the data API and form encoding with the token endpoint', async () => {
    mockSecureFetchWithValidation
      .mockResolvedValueOnce(Response.json({ access_token: 'exchanged-token', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ data: [] }))

    await requestZoomInfo(
      { ...REQUEST, clientId: 'client-media-type', clientSecret: 'secret' },
      'request-media-type'
    )

    const [tokenCall, apiCall] = mockSecureFetchWithValidation.mock.calls
    expect(tokenCall[1].headers).toMatchObject({
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    })
    expect(apiCall[1].headers).toMatchObject({
      Accept: 'application/vnd.api+json',
      'Content-Type': 'application/vnd.api+json',
    })
  })

  it.each([
    [
      'a detail without a title',
      { title: '', detail: 'Unsupported media type.' },
      'Unsupported media type.',
    ],
    [
      'a title and a detail',
      { title: 'Bad request', detail: 'Unknown field.' },
      'Bad request: Unknown field.',
    ],
  ])('reports a provider error carrying %s', async (_case, error, message) => {
    mockSecureFetchWithValidation.mockResolvedValue(
      Response.json({ errors: [error] }, { status: 400 })
    )

    await expect(
      requestZoomInfo({ ...REQUEST, accessToken: 'minted-token' }, 'request-error')
    ).rejects.toMatchObject({ message, status: 400 })
  })

  it('refuses a request carrying neither inline credentials nor a token, before any call', async () => {
    await expect(
      requestZoomInfo({ ...REQUEST, clientId: 'client-only' }, 'request-2')
    ).rejects.toMatchObject({ status: 400 })
    expect(mockSecureFetchWithValidation).not.toHaveBeenCalled()
  })

  it.each([
    ['a blank', '   ', 'client-blank-token'],
    ['a non-string', 123, 'client-numeric-token'],
  ])(
    'refuses %s access token in the token response before calling the API',
    async (_case, token, clientId) => {
      mockSecureFetchWithValidation.mockResolvedValue(
        Response.json({ access_token: token, expires_in: 3600 })
      )

      await expect(
        requestZoomInfo({ ...REQUEST, clientId, clientSecret: 'secret' }, 'request-4')
      ).rejects.toMatchObject({
        message: 'ZoomInfo token response missing access_token',
        status: 500,
      })
      expect(mockSecureFetchWithValidation).toHaveBeenCalledTimes(1)
    }
  )
})
