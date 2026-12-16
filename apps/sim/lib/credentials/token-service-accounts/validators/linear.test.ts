import { jsonResponse } from '@sim/testing/helpers/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { validateLinearServiceAccount } from '@/lib/credentials/token-service-accounts/validators/linear'

const mockFetch = vi.fn()

describe('validateLinearServiceAccount', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
  })

  it('throws invalid_credentials on 200 with authentication errors', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(
        {
          errors: [{ message: 'Not authorized', extensions: { code: 'authentication_error' } }],
        },
        200
      )
    )

    await expect(
      validateLinearServiceAccount({ apiToken: 'lin_api_revoked' })
    ).rejects.toMatchObject({
      name: 'TokenServiceAccountValidationError',
      code: 'invalid_credentials',
      status: 200,
    })
  })

  it('throws provider_unavailable on 400 with a rate-limit body', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(
        {
          errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }],
        },
        400
      )
    )

    await expect(validateLinearServiceAccount({ apiToken: 'lin_api_abc' })).rejects.toMatchObject({
      name: 'TokenServiceAccountValidationError',
      code: 'provider_unavailable',
      status: 400,
    })
  })

  it('throws invalid_credentials on 400 with an authentication body', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(
        {
          errors: [
            { message: 'Authentication required', extensions: { code: 'authentication_error' } },
          ],
        },
        400
      )
    )

    await expect(validateLinearServiceAccount({ apiToken: 'lin_api_bad' })).rejects.toMatchObject({
      name: 'TokenServiceAccountValidationError',
      code: 'invalid_credentials',
      status: 400,
    })
  })

  it('throws provider_unavailable on an ambiguous 400 body', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ errors: [{ message: 'Malformed request' }] }, 400)
    )

    await expect(validateLinearServiceAccount({ apiToken: 'lin_api_abc' })).rejects.toMatchObject({
      name: 'TokenServiceAccountValidationError',
      code: 'provider_unavailable',
      status: 400,
    })
  })

  it('identifies a client-credentials app token by its workspace when Linear returns no viewer', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(
        {
          data: { viewer: null, organization: { id: 'org-1', name: 'Acme' } },
          errors: [{ message: 'Forbidden', extensions: { code: 'FORBIDDEN' } }],
        },
        200
      )
    )

    const result = await validateLinearServiceAccount({
      apiToken: 'lin_oauth_minted',
      authMethod: 'client_credentials',
    })

    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer lin_oauth_minted')
    expect(result.principal).toEqual({ kind: 'tenant', id: 'org-1', label: 'Acme' })
    expect(result.storedMetadata).toEqual({ organizationId: 'org-1' })
  })

  it('still refuses a pasted key that answers with no viewer', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ data: { viewer: null, organization: { id: 'org-1', name: 'Acme' } } }, 200)
    )

    await expect(validateLinearServiceAccount({ apiToken: 'lin_api_abc' })).rejects.toMatchObject({
      code: 'provider_unavailable',
    })
  })
})
