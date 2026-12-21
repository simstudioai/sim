/**
 * The usage reports' reads against real PostgreSQL and Redis (SIM-1874): a public breakdown and
 * summary must equal the ledger's own sums, on a cold cache and a warm one, and a warm read of
 * settled days must not touch the ledger, whose full scan a large organization's report cannot
 * finish before the replica cancels it.
 */
import { db, dbReplica } from '@sim/db'
import { user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  buildUsageAnalyticsScope,
  densifyUsageSeries,
  type UsageAnalyticsWindow,
  type UsageGroupRow,
} from '@/lib/billing/core/usage-analytics'
import {
  readUsageBreakdown,
  readUsageDays,
  readUsageGroups,
} from '@/lib/billing/core/usage-analytics-queries'
import type { BillingEntity } from '@/lib/billing/core/usage-log'
import { getRedisClient } from '@/lib/core/config/redis'

const TIMEZONE = 'America/Los_Angeles'
const DAY_MS = 86_400_000
const members = [`usage-report-${generateId()}`, `usage-report-${generateId()}`]
const period = { start: new Date('2026-01-01T00:00:00Z'), end: new Date('2027-01-01T00:00:00Z') }

/** Thirty of the viewer's days across the spring clock change, all long settled. */
const window = {
  kind: 'range',
  from: new Date('2026-02-20T08:00:00Z'),
  to: new Date('2026-03-22T07:00:00Z'),
} satisfies UsageAnalyticsWindow

/** How long the seeded rows run, from a day before the instant they are seeded from. */
const SEEDED_MS = 2100 * 23 * 60_000

/** Each test reads its own payer, so none starts on another's cache. */
async function seedPayer(from: Date = window.from): Promise<BillingEntity> {
  const entity: BillingEntity = { type: 'organization', id: `org-${generateId()}` }
  await db.execute(sql`
    INSERT INTO usage_log (id, user_id, category, source, description, cost, billing_entity_type,
      billing_entity_id, billing_period_start, billing_period_end, created_at, metadata)
    SELECT ${entity.id} || n, (ARRAY[${members[0]}, ${members[1]}])[1 + n % 2],
      (CASE WHEN n % 11 = 0 THEN 'model_unbilled' ELSE 'model' END)::usage_log_category,
      (ARRAY['workflow', 'copilot', 'wand']::usage_log_source[])[1 + n % 3], 'model-' || n % 4,
      CASE WHEN n % 11 = 0 THEN 0 ELSE (n % 97) / 100.0 END, 'organization', ${entity.id},
      ${period.start.toISOString()}::timestamp, ${period.end.toISOString()}::timestamp,
      ${from.toISOString()}::timestamp - interval '1 day' + n * interval '23 minutes',
      jsonb_build_object('inputTokens', n % 7, 'outputTokens', n % 5)
    FROM generate_series(1, 2100) AS n`)
  return entity
}

async function cachedSegments(entity: BillingEntity): Promise<number> {
  return (await getRedisClient().keys(`usage-segment:*${entity.id}*`)).length
}

const byKey = (rows: (Omit<UsageGroupRow, 'cost'> & { cost: number | string })[]) =>
  Object.fromEntries(
    rows.map(({ key, cost, ...figures }) => [key, { ...figures, cost: Number(cost).toFixed(6) }])
  )

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    members.map((id) => ({
      id,
      name: 'Usage report fixture',
      email: `${id}@usage-report.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(async () => {
  for (const id of members) await db.delete(user).where(eq(user.id, id))
})

describe('usage report reads', () => {
  it.each(['member', 'source', 'model', 'byok'] as const)(
    'serves the public %s breakdown exactly, then again without a ledger read',
    async (dimension) => {
      const entity = await seedPayer()
      const read = () =>
        readUsageGroups({ entity, window, timezone: TIMEZONE, dimension, maxRows: 10_000 })
      const ledger = byKey(
        await readUsageBreakdown(buildUsageAnalyticsScope(entity, window), dimension)
      )
      expect(Object.keys(ledger).length).toBeGreaterThan(0)
      expect(byKey(await read())).toEqual(ledger)
      await vi.waitFor(async () => expect(await cachedSegments(entity)).toBe(30))

      const select = vi.spyOn(dbReplica, 'select')
      expect(byKey(await read())).toEqual(ledger)
      expect(select).not.toHaveBeenCalled()
    }
  )

  it('sums the summary series to the ledger, in the viewer days the ledger rows fall on', async () => {
    const entity = await seedPayer()
    const days = await readUsageDays({ entity, window, timezone: TIMEZONE, dimension: 'source' })
    const series = densifyUsageSeries(days, window, 'day', TIMEZONE)
    const ledger = await db.execute<{ day: string; cost: string; events: number }>(sql`
      SELECT to_char((created_at AT TIME ZONE 'UTC') AT TIME ZONE ${TIMEZONE}, 'YYYY-MM-DD') AS day,
             sum(cost)::text AS cost, count(*)::integer AS events
      FROM usage_log
      WHERE billing_entity_id = ${entity.id}
        AND created_at >= ${window.from.toISOString()}::timestamp
        AND created_at < ${window.to.toISOString()}::timestamp
      GROUP BY 1 ORDER BY 1`)
    expect(series).toHaveLength(30)
    expect(
      series.map((point) => [point.timestamp.slice(0, 10), point.cost.toFixed(6), point.events])
    ).toEqual(ledger.map((row) => [row.day, Number(row.cost).toFixed(6), row.events]))
  })

  it('reads a period still running exactly, at most a week per statement and nothing after now', async () => {
    const now = Date.now()
    const running: UsageAnalyticsWindow = {
      kind: 'period',
      period: {
        source: 'reporting',
        start: new Date(now - 20 * DAY_MS),
        end: new Date(now + 200 * DAY_MS),
        anchorDate: null,
        interval: null,
      },
    }
    const entity = await seedPayer(new Date(now - SEEDED_MS + DAY_MS - 60_000))
    const ledger = byKey(
      await readUsageBreakdown(buildUsageAnalyticsScope(entity, running), 'member')
    )
    const send = vi.spyOn(dbReplica.$client, 'unsafe')
    const read = () =>
      readUsageGroups({
        entity,
        window: running,
        timezone: TIMEZONE,
        dimension: 'member',
        maxRows: 9,
      })
    expect(byKey(await read())).toEqual(ledger)

    const spans = send.mock.calls.map(([, params]) =>
      (params ?? [])
        .filter((param) => typeof param === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(param))
        .map((param) => Date.parse(String(param)))
    )
    expect(spans.length).toBeGreaterThanOrEqual(3)
    for (const span of spans) {
      expect(span).toHaveLength(2)
      expect(span[1] - span[0]).toBeLessThanOrEqual(7 * DAY_MS)
      expect(span[1]).toBeLessThanOrEqual(Date.now())
    }
  })

  it('returns a cached window with more groups than the bound whole, for the caller to refuse', async () => {
    const entity = await seedPayer()
    const read = () =>
      readUsageGroups({ entity, window, timezone: TIMEZONE, dimension: 'member', maxRows: 1 })
    expect(await read()).toHaveLength(2)
  })

  it('still stops a stamped-period read of the ledger one row past the bound', async () => {
    const entity = await seedPayer()
    const stamped: UsageAnalyticsWindow = {
      kind: 'period',
      period: { ...period, source: 'stripe', anchorDate: null, interval: null },
    }
    const read = (maxRows: number) =>
      readUsageGroups({
        entity,
        window: stamped,
        timezone: TIMEZONE,
        dimension: 'model',
        maxRows,
      })
    expect(await read(1)).toHaveLength(2)
    expect(await cachedSegments(entity)).toBe(0)
  })
})
