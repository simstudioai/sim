import { resetEnvMock, setEnv } from '@sim/testing'
import { jsonResponse } from '@sim/testing/helpers/http'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

beforeAll(() => {
  setEnv({ TRELLO_API_KEY: undefined })
})

afterAll(resetEnvMock)

import { validateTrelloServiceAccount } from '@/lib/credentials/token-service-accounts/validators/trello'

const FIELDS = { apiToken: 'ATTA0a1b2c3d' }

const mockFetch = vi.fn()

describe('validateTrelloServiceAccount', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    setEnv({ TRELLO_API_KEY: 'sim-api-key' })
  })

  it('throws invalid_credentials on 401 with an invalid token body', async () => {
    mockFetch.mockResolvedValue(jsonResponse('invalid token', 401))

    await expect(validateTrelloServiceAccount(FIELDS)).rejects.toMatchObject({
      name: 'TokenServiceAccountValidationError',
      code: 'invalid_credentials',
      status: 401,
    })
  })

  it('throws provider_unavailable on 401 with an invalid key body', async () => {
    mockFetch.mockResolvedValue(jsonResponse('invalid key', 401))

    await expect(validateTrelloServiceAccount(FIELDS)).rejects.toMatchObject({
      name: 'TokenServiceAccountValidationError',
      code: 'provider_unavailable',
      status: 401,
      logDetail: { step: 'members_me', reason: 'Trello rejected the server API key' },
    })
  })
})
