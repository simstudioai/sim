import { inputValidationMock } from '@sim/testing/mocks/input-validation.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import { validateExpensifyServiceAccount } from '@/lib/credentials/token-service-accounts/validators/token-checks'

/** Expensify sends every reply, failures included, as HTTP 200 text/plain. */
function expensifyReply(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
  })
}

const fields = { apiToken: 'secret', providerWorkspaceId: 'aa_api_example_com' }

describe('Expensify saved partner credential verification', () => {
  it('rejects a wrong secret that Expensify refuses inside an HTTP 200 reply', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          expensifyReply({ responseMessage: 'Authentication error', responseCode: 401 })
        )
    )

    await expect(validateExpensifyServiceAccount(fields)).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
  })

  it('does not blame the credentials for an Expensify server error', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(expensifyReply({ responseMessage: 'Generic error', responseCode: 500 }))
    )

    await expect(validateExpensifyServiceAccount(fields)).rejects.toMatchObject({
      code: 'provider_unavailable',
    })
  })
})
