import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockCheckModelRetirements } = vi.hoisted(() => ({ mockCheckModelRetirements: vi.fn() }))

vi.mock('@/lib/provider-models/retirement/check', () => ({
  checkModelRetirements: mockCheckModelRetirements,
}))

import { GET } from '@/app/api/cron/retired-model-check/route'

const CRON_SECRET = 'cron-secret-for-tests'
const URL_PATH = 'http://localhost:3000/api/cron/retired-model-check'
const logger = getMockLogger('RetiredModelCheckAPI')

function cronRequest(authorization?: string) {
  return createMockRequest('GET', undefined, authorization ? { authorization } : {}, URL_PATH)
}

const CLEAN_REPORT = { checkedModels: 84, findings: [], unread: [], alert: null }

const ALERTING_REPORT = {
  checkedModels: 83,
  findings: [{ provider: 'google', model: 'gemini-x', reason: 'retired', evidence: 'HTTP 404' }],
  unread: [
    { provider: 'xai', evidence: 'no platform key', lasting: true },
    { provider: 'zai', model: 'glm-x', evidence: 'HTTP 503', lasting: false },
  ],
  alert: { subject: '1 catalog model retired or retiring', message: '- gemini-x (Google): ...' },
}

describe('GET /api/cron/retired-model-check', () => {
  beforeEach(() => {
    setEnv({ CRON_SECRET })
    setEnvFlags({ isHosted: true })
    mockCheckModelRetirements.mockReset()
  })

  afterEach(() => {
    resetEnvMock()
    resetEnvFlagsMock()
  })

  it.each([
    ['no credentials', undefined],
    ['a wrong secret', 'Bearer not-the-cron-secret'],
  ])('refuses %s before running the check', async (_case, authorization) => {
    const response = await GET(cronRequest(authorization))

    expect(response.status).toBe(401)
    expect(mockCheckModelRetirements).not.toHaveBeenCalled()
  })

  it('skips a deployment that runs no hosted models, without running the check', async () => {
    setEnvFlags({ isHosted: false })

    const response = await GET(cronRequest(`Bearer ${CRON_SECRET}`))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'skip' })
    expect(mockCheckModelRetirements).not.toHaveBeenCalled()
  })

  // Hosted alerting raises on this line's `findings` and `blindSpots` and clears on its zeros.
  it.each([
    ['a clean run, whose zeros clear the alert', CLEAN_REPORT, { findings: 0, blindSpots: 0 }],
    ['a run that needs a person', ALERTING_REPORT, { findings: 1, blindSpots: 1 }],
  ])('logs the summary line for %s', async (_case, report, counts) => {
    mockCheckModelRetirements.mockResolvedValueOnce(report)

    const response = await GET(cronRequest(`Bearer ${CRON_SECRET}`))

    expect(response.status).toBe(200)
    expect(logger.info).toHaveBeenCalledWith(
      'Retired model check finished',
      expect.objectContaining(counts)
    )
  })

  it('logs and answers with the alert naming the models when a person is needed', async () => {
    mockCheckModelRetirements.mockResolvedValueOnce(ALERTING_REPORT)

    const response = await GET(cronRequest(`Bearer ${CRON_SECRET}`))

    expect((await response.json()).alert).toEqual(ALERTING_REPORT.alert)
    expect(logger.warn).toHaveBeenCalledWith('Retired model check alert', ALERTING_REPORT.alert)
  })
})
