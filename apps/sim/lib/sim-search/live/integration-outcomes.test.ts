/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import type { SearchIntegrationOutcome } from '@/lib/organizations/member-activity/record'
import { integrationOutcomes } from '@/lib/sim-search/live/integration-outcomes'

function outcomeOf(...statuses: SearchIntegrationOutcome[]) {
  return integrationOutcomes(statuses.map((status) => ({ provider: 'jira', status }))).get('jira')
}

describe('integrationOutcomes', () => {
  it('reports one outcome per integration searched, and none for an integration not searched', () => {
    const outcomes = integrationOutcomes([
      { provider: 'google_drive', status: 'ok' },
      { provider: 'slack', status: 'timeout' },
      { provider: 'google_drive', status: 'ok' },
    ])
    expect(Object.fromEntries(outcomes)).toEqual({ google_drive: 'ok', slack: 'timeout' })
    expect(integrationOutcomes([]).size).toBe(0)
  })

  it('keeps a status every account and query reported', () => {
    expect(outcomeOf('ok', 'ok')).toBe('ok')
    expect(outcomeOf('partial')).toBe('partial')
    expect(outcomeOf('reconnect', 'reconnect')).toBe('reconnect')
  })

  it('reports an integration that answered only some of its accounts or queries as partial', () => {
    expect(outcomeOf('ok', 'partial')).toBe('partial')
    expect(outcomeOf('ok', 'reconnect')).toBe('partial')
    expect(outcomeOf('partial', 'timeout', 'unavailable')).toBe('partial')
  })

  it('reports the most severe of different failures', () => {
    expect(outcomeOf('reconnect', 'rate_limited')).toBe('rate_limited')
    expect(outcomeOf('rate_limited', 'timeout', 'reconnect')).toBe('timeout')
    expect(outcomeOf('timeout', 'unavailable')).toBe('unavailable')
  })
})
