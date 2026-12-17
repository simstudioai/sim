import { createRouteContext } from '@sim/testing/helpers/http'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Hosted alerting reads the route's lines as the production logger writes them, so this file runs
 * the real logger in production mode and asserts on the JSON it prints.
 */
const { mockCheckModelRetirements } = vi.hoisted(() => {
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('LOG_LEVEL', 'INFO')
  return { mockCheckModelRetirements: vi.fn() }
})

vi.unmock('@sim/logger')
vi.mock('@/lib/provider-models/retirement', () => ({
  checkModelRetirements: mockCheckModelRetirements,
}))

import { GET } from '@/app/api/cron/retired-model-check/route'

const CRON_SECRET = 'cron-secret-for-tests'
const URL_PATH = 'http://localhost:3000/api/cron/retired-model-check'

function cronRequest(authorization?: string) {
  return createMockRequest('GET', undefined, authorization ? { authorization } : {}, URL_PATH)
}

let printed: string[] = []

/** The route's JSON log line with `message`, as the production logger serialized it. */
function loggedLine(message: string): Record<string, unknown> | undefined {
  return printed
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>]
      } catch {
        return []
      }
    })
    .find((entry) => entry.module === 'RetiredModelCheckAPI' && entry.message === message)
}

const CLEAN_REPORT = { checkedModels: 84, findings: [], unread: [], alert: null }

const ALERT = {
  subject: '1 catalog model retired or retiring',
  message: '- gemini-x (Google): generateContent HTTP 404; no longer served',
}

const RETIRED = {
  provider: 'google',
  model: 'gemini-x',
  reason: 'retired',
  urgent: true,
  evidence: 'HTTP 404',
}
const RETIRING = {
  provider: 'openai',
  model: 'gpt-x',
  reason: 'retires-soon',
  urgent: false,
  evidence: 'shutdown date 2026-12-28',
}
const PASSING_FAILURE = { provider: 'zai', evidence: 'HTTP 503', lasting: false }

const ALERTING_REPORT = {
  checkedModels: 84,
  findings: [RETIRED, RETIRING],
  unread: [{ provider: 'xai', evidence: 'no platform key', lasting: true }],
  alert: ALERT,
}

/** A run where a provider failed in passing: it may hide a finding, so it must not clear one. */
const INCOMPLETE_REPORT = {
  checkedModels: 74,
  findings: [],
  unread: [PASSING_FAILURE],
  alert: null,
}

/** An incomplete run that still found a model failing now: the count must reach alerting. */
const INCOMPLETE_URGENT_REPORT = {
  checkedModels: 74,
  findings: [RETIRED],
  unread: [PASSING_FAILURE],
  alert: ALERT,
}

/** A provider blind for a lasting reason may hide its models' findings, but not other blind spots. */
const BLIND_REPORT = {
  checkedModels: 77,
  findings: [],
  unread: [{ provider: 'xai', evidence: 'no platform key', lasting: true }],
  alert: null,
}

describe('GET /api/cron/retired-model-check', () => {
  beforeEach(() => {
    setEnv({ CRON_SECRET })
    setEnvFlags({ isHosted: true })
    mockCheckModelRetirements.mockReset()
    printed = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line))
    })
  })

  afterEach(() => {
    resetEnvMock()
    resetEnvFlagsMock()
  })

  it.each([
    ['no credentials', undefined],
    ['a wrong secret', 'Bearer not-the-cron-secret'],
  ])('refuses %s before running the check', async (_case, authorization) => {
    const response = await GET(cronRequest(authorization), createRouteContext({}))

    expect(response.status).toBe(401)
    expect(mockCheckModelRetirements).not.toHaveBeenCalled()
  })

  it('skips a deployment that runs no hosted models, without running the check', async () => {
    setEnvFlags({ isHosted: false })

    const response = await GET(cronRequest(`Bearer ${CRON_SECRET}`), createRouteContext({}))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'skip' })
    expect(mockCheckModelRetirements).not.toHaveBeenCalled()
  })

  it.each([
    [
      'a clean run, whose zeros clear the alerts',
      CLEAN_REPORT,
      { checkedModels: 84, incomplete: 0, urgentFindings: 0, scheduledFindings: 0, blindSpots: 0 },
      [],
    ],
    [
      'a run that needs a person',
      ALERTING_REPORT,
      { checkedModels: 84, incomplete: 0, urgentFindings: 1, scheduledFindings: 1, blindSpots: 1 },
      [],
    ],
    [
      'a run a passing failure left incomplete, with no zeros to clear an alert',
      INCOMPLETE_REPORT,
      { checkedModels: 74, incomplete: 1 },
      ['urgentFindings', 'scheduledFindings', 'blindSpots'],
    ],
    [
      'an incomplete run that still found a model failing now',
      INCOMPLETE_URGENT_REPORT,
      { checkedModels: 74, incomplete: 1, urgentFindings: 1 },
      ['scheduledFindings', 'blindSpots'],
    ],
    [
      'a run with a lasting blind spot, with no finding zeros to clear an alert',
      BLIND_REPORT,
      { checkedModels: 77, incomplete: 0, blindSpots: 1 },
      ['urgentFindings', 'scheduledFindings'],
    ],
  ])('writes the summary line for %s', async (_case, report, counts, absent) => {
    mockCheckModelRetirements.mockResolvedValueOnce(report)

    const response = await GET(cronRequest(`Bearer ${CRON_SECRET}`), createRouteContext({}))

    expect(response.status).toBe(200)
    const summary = loggedLine('Retired model check finished')
    expect(summary).toMatchObject(counts)
    for (const field of absent) expect(summary).not.toHaveProperty(field)
  })

  it('writes the alert under its own field, keeping the line findable by its message', async () => {
    mockCheckModelRetirements.mockResolvedValueOnce(ALERTING_REPORT)

    const response = await GET(cronRequest(`Bearer ${CRON_SECRET}`), createRouteContext({}))

    expect((await response.json()).alert).toEqual(ALERT)
    expect(loggedLine('Retired model check alert')).toMatchObject({ level: 'WARN', alert: ALERT })
  })
})
