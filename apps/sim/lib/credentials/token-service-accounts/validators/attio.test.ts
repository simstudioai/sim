import { jsonResponse } from '@sim/testing/helpers/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TokenServiceAccountValidationError } from '@/lib/credentials/token-service-accounts/errors'
import { validateAttioServiceAccount } from '@/lib/credentials/token-service-accounts/validators/attio'

const mockFetch = vi.fn()

async function expectValidationError(
  promise: Promise<unknown>,
  code: string
): Promise<TokenServiceAccountValidationError> {
  const error = await promise.then(
    () => {
      throw new Error('expected validation to throw')
    },
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(TokenServiceAccountValidationError)
  expect((error as TokenServiceAccountValidationError).code).toBe(code)
  return error as TokenServiceAccountValidationError
}

describe('validateAttioServiceAccount', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
  })

  it('maps a revoked token (active === false) to invalid_credentials', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ active: false }))

    await expectValidationError(
      validateAttioServiceAccount({ apiToken: 'revoked-token' }),
      'invalid_credentials'
    )
  })
})
