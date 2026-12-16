import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.unmock('drizzle-orm')
vi.unmock('@sim/db/schema')

const execute = dbChainMockFns.execute

const dialect = new PgDialect()

function getCapturedQuery(): SQL {
  const query = execute.mock.calls.at(-1)?.[0] as SQL | undefined
  if (!query) throw new Error('Expected a captured Global Work query')
  return query
}

import {
  buildZeroFilledGlobalWorkDailySeries,
  GLOBAL_WORK_FORMULA,
  getGlobalWorkMonthWindow,
  getGlobalWorkSummary,
  getLatestCompletedGlobalWorkMonth,
} from '@/lib/global-work/summary'

afterAll(resetDbChainMock)

describe('Global Work Pacific reporting windows', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('defaults to the latest completed Pacific month across a year boundary', () => {
    expect(getLatestCompletedGlobalWorkMonth(new Date('2026-01-15T12:00:00.000Z'))).toBe('2025-12')
  })

  it('uses the spring DST offset in March', () => {
    const window = getGlobalWorkMonthWindow('2026-03')
    expect(window.periodStart.toISOString()).toBe('2026-03-01T08:00:00.000Z')
    expect(window.periodEnd.toISOString()).toBe('2026-04-01T07:00:00.000Z')
  })

  it('uses the fall DST offset in November', () => {
    const window = getGlobalWorkMonthWindow('2026-11')
    expect(window.periodStart.toISOString()).toBe('2026-11-01T07:00:00.000Z')
    expect(window.periodEnd.toISOString()).toBe('2026-12-01T08:00:00.000Z')
  })

  it('zero-fills every elapsed Pacific day in a current-month series', () => {
    const rows = buildZeroFilledGlobalWorkDailySeries({
      month: '2026-07',
      isCurrentMonth: true,
      now: new Date('2026-07-09T19:00:00.000Z'),
      unitsByDate: new Map([
        ['2026-07-02', { workflow: 2, mothership: 3 }],
        ['2026-07-09', { workflow: 1, mothership: 0 }],
      ]),
    })

    expect(rows).toHaveLength(9)
    expect(rows[0]).toEqual({
      date: '2026-07-01',
      units: 0,
      workflow: 0,
      mothership: 0,
    })
    expect(rows[1]).toEqual({
      date: '2026-07-02',
      units: 5,
      workflow: 2,
      mothership: 3,
    })
    expect(rows[8].date).toBe('2026-07-09')
  })

  it('derives totals and source breakdown from aggregated source rows', async () => {
    execute.mockResolvedValueOnce([
      { source: 'workflow', date: '2026-06-10', units: '7' },
      { source: 'mothership', date: '2026-06-10', units: '5' },
    ])

    const summary = await getGlobalWorkSummary('2026-06', new Date('2026-07-09T12:00:00.000Z'))

    expect(summary.attribution).toBe('estimated')
    expect(summary.scope).toEqual({ type: 'global', id: null })
    expect(summary.formula).toEqual(GLOBAL_WORK_FORMULA)
    expect(summary.units).toBe(12)
    expect(summary.humanEquivalentHours).toBe(1)
    expect(summary.sources).toEqual([
      { source: 'workflow', units: 7, humanEquivalentHours: 0.58 },
      { source: 'mothership', units: 5, humanEquivalentHours: 0.42 },
    ])
    expect(summary.daily[9]).toEqual({
      date: '2026-06-10',
      units: 12,
      workflow: 7,
      mothership: 5,
    })
  })

  it('encodes month boundaries before passing raw SQL parameters to postgres.js', async () => {
    execute.mockResolvedValueOnce([])

    await getGlobalWorkSummary('2026-06', new Date('2026-07-09T12:00:00.000Z'))

    const { params } = dialect.sqlToQuery(getCapturedQuery())
    expect(params.slice(0, 4)).toEqual([
      '2026-06-01T07:00:00.000Z',
      '2026-07-01T07:00:00.000Z',
      '2026-06-01T07:00:00.000Z',
      '2026-07-01T07:00:00.000Z',
    ])
    expect(params.slice(0, 4).every((parameter) => !(parameter instanceof Date))).toBe(true)
  })

  it('filters a user by recorded actor without changing payer eligibility', async () => {
    execute.mockResolvedValueOnce([])

    const summary = await getGlobalWorkSummary('2026-06', new Date('2026-07-09T12:00:00.000Z'), {
      type: 'user',
      id: 'user-1',
    })

    const query = dialect.sqlToQuery(getCapturedQuery())
    expect(query.sql).toContain('su.actor_user_id = $')
    expect(query.params.filter((parameter) => parameter === 'user-1')).toHaveLength(2)
    expect(summary.scope).toEqual({ type: 'user', id: 'user-1' })
  })
})
