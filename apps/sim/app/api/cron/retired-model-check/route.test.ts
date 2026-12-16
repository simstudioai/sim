import { jsonResponse } from '@sim/testing/helpers/http'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/cron/retired-model-check/route'
import { getStaticProviderModels } from '@/providers/models'

const CRON_SECRET = 'cron-secret-for-tests'
const URL_PATH = 'http://localhost:3000/api/cron/retired-model-check'

const fetchMock = vi.fn()

function cronRequest(authorization?: string) {
  return createMockRequest('GET', undefined, authorization ? { authorization } : {}, URL_PATH)
}

describe('GET /api/cron/retired-model-check', () => {
  beforeEach(() => {
    setEnv({ CRON_SECRET, GEMINI_API_KEY_1: 'gemini-platform-key' })
    setEnvFlags({ isHosted: true })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    resetEnvMock()
    resetEnvFlagsMock()
  })

  it.each([
    ['no credentials', undefined],
    ['a wrong secret', 'Bearer not-the-cron-secret'],
  ])('refuses %s before calling any provider', async (_case, authorization) => {
    const response = await GET(cronRequest(authorization))

    expect(response.status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('skips a deployment that runs no hosted models, without calling any provider', async () => {
    setEnvFlags({ isHosted: false })

    const response = await GET(cronRequest(`Bearer ${CRON_SECRET}`))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'skip' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('answers 200 with the alert the scheduler forwards when a model is retired', async () => {
    const retired = getStaticProviderModels('google').find(
      (model) => model.sunset?.status !== 'deprecated'
    )?.id
    fetchMock.mockImplementation(async (input: string | URL) =>
      retired && String(input).includes(`/models/${retired}:`)
        ? jsonResponse({ error: { status: 'NOT_FOUND' } }, 404)
        : jsonResponse({ candidates: [] })
    )

    const response = await GET(cronRequest(`Bearer ${CRON_SECRET}`))

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.alert).toEqual({ subject: expect.any(String), message: expect.any(String) })
    expect(body.alert.message).toContain(retired)
  })
})
