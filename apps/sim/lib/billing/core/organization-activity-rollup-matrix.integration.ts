import { describe, expect, it, vi } from 'vitest'
import {
  connection,
  DAY,
  database,
  expectBreakdownsMatch,
  expectSummariesMatch,
  HOUR,
  legacySummary,
  longWindow,
  NOW,
  NOW_HOUR,
  registerRollupFixture,
  servedSummary,
  TIMEZONES,
} from '@/lib/billing/core/organization-activity-rollup.test-helpers'

const holder = vi.hoisted(() => ({ database: null as unknown as object }))

/** Every pool of the app is this test's connection, scoped to its own schema. */
vi.mock('@sim/db', () => {
  const pool = new Proxy(
    {},
    {
      get: (_target, key) => {
        const value = Reflect.get(holder.database, key)
        return typeof value === 'function' ? value.bind(holder.database) : value
      },
    }
  )
  return {
    db: pool,
    dbReplica: pool,
    dbFor: () => pool,
    runOutsideTransactionContext: <T>(work: () => T) => work(),
  }
})
vi.mock('@/lib/core/config/redis', () => ({
  getRedisClient: () => {
    throw new Error('Redis is not used by this suite; the usage cache reads the ledger')
  },
}))
/**
 * The legacy oracle is the uncached SQL (a cached settled day would hide the changes the
 * failure-mode cases make), so every segment misses and the window is read in one range, exactly
 * as a cold cache reads it. The rollup's chat days go through the same cold path.
 */
vi.mock('@/lib/billing/core/usage-segment-cache', () => ({
  readThroughSegments: async <T>({
    segments,
    fetchRange,
  }: {
    segments: { from: Date; to: Date }[]
    fetchRange: (from: Date, to: Date) => Promise<Map<string, T>>
  }): Promise<[string, T][]> => {
    const first = segments[0]
    const last = segments[segments.length - 1]
    if (!first || !last) return []
    const hours = await fetchRange(first.from, last.to)
    return [...hours].map(([hour, value]) => [hour.slice(0, 10), value])
  },
}))

import { readRollupState } from '@/lib/billing/activity-rollup/state'
import { planRollupRead } from '@/lib/billing/core/organization-activity-rollup-queries'

holder.database = database
registerRollupFixture()

describe('organization activity rollup', () => {
  it('backfills to the oldest run and keeps the newest hours live', async () => {
    const state = await readRollupState()
    expect(state?.backfillCompletedAt).not.toBeNull()
    expect(state?.freshThrough?.getTime()).toBe(NOW_HOUR - 3 * HOUR)
    const [oldest] = await connection.unsafe<{ hourMs: number }[]>(
      `SELECT (extract(epoch FROM date_trunc('hour', min(started_at))) * 1000)::float8 AS "hourMs"
       FROM workflow_execution_logs`
    )
    expect(state?.coverageStart?.getTime()).toBe(Number(oldest?.hourMs))
    const plan = planRollupRead(state, { from: new Date(NOW.getTime() - 30 * DAY), to: NOW }, NOW)
    expect(plan?.rollup).not.toBeNull()
    expect(plan?.live).toHaveLength(2)
  })

  it('reproduces every summary across time zones, windows, and bucket sizes', async () => {
    await expectSummariesMatch(TIMEZONES)
  }, 300_000)

  it('serves a stored cell whose hour stays on one local day instead of reading it live', async () => {
    const legacy = await legacySummary(longWindow(), 'UTC')
    const [cell] = await connection.unsafe<
      { workspace_id: string; bucket_start: string; workflow_id: string; trigger: string }[]
    >(
      `UPDATE workflow_activity_hourly SET runs = runs + 1000
       WHERE ctid = (SELECT h.ctid FROM workflow_activity_hourly h WHERE h.workspace_id = 'ws1'
         AND h.bucket_start < (SELECT fresh_through FROM activity_rollup_state) - interval '1 day'
         ORDER BY h.bucket_start DESC LIMIT 1)
       RETURNING workspace_id, bucket_start::text, workflow_id, trigger`
    )
    if (!cell) throw new Error('No stored cell to bump')
    try {
      const served = await servedSummary(longWindow(), 'UTC', {})
      expect(served.totals.workflowRuns).toBe(legacy.totals.workflowRuns + 1000)
    } finally {
      await connection`UPDATE workflow_activity_hourly SET runs = runs - 1000
        WHERE workspace_id = ${cell.workspace_id} AND bucket_start = ${cell.bucket_start}::timestamp
          AND workflow_id = ${cell.workflow_id} AND trigger = ${cell.trigger}`
    }
  })

  it('reproduces every breakdown page for every dimension and sort', async () => {
    await expectBreakdownsMatch(TIMEZONES)
  }, 600_000)
})
