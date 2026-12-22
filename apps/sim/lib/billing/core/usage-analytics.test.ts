import { describe, expect, it } from 'vitest'
import type { ResolvedUsagePeriod } from '@/lib/billing/core/reporting-period'
import {
  buildUsageAnalyticsScope,
  densifyUsageSeries,
  foldUsageBreakdown,
  mergeRowsByKey,
  resolveComparisonWindow,
  resolveUsageAnalyticsWindow,
  resolveUsageBucket,
  resolveUsageCalendarWindow,
  sumUsageDays,
  USAGE_SETTLE_MS,
  usageBucketTimestamps,
  usageDaysCost,
  usageWindowLedgerFilter,
  UsageWindowRangeInvertedError,
  UsageWindowRangeTooLargeError,
  usageWindowSegments,
} from '@/lib/billing/core/usage-analytics'

const ENTITY = { type: 'organization', id: 'org-1' } as const

function period(overrides: Partial<ResolvedUsagePeriod> = {}): ResolvedUsagePeriod {
  return {
    start: new Date('2026-08-01T00:00:00.000Z'),
    end: new Date('2026-09-01T00:00:00.000Z'),
    source: 'stripe',
    anchorDate: null,
    interval: null,
    ...overrides,
  }
}

/** The generated predicate as SQL-ish text, for asserting which columns it filters. */
function scopeShape(window: Parameters<typeof buildUsageAnalyticsScope>[1]): string {
  return JSON.stringify(buildUsageAnalyticsScope(ENTITY, window))
}

describe('buildUsageAnalyticsScope', () => {
  it('matches a reporting period on created_at, not on the stamps', () => {
    // A reporting period is derived from an anchor date and is not what rows carry,
    // so matching the stamps would return nothing for every enterprise org.
    const shape = scopeShape({
      kind: 'period',
      period: period({ source: 'reporting', anchorDate: '2026-08-01', interval: 'month' }),
    })
    expect(shape).toContain('usageLog.createdAt')
    expect(shape).not.toContain('usageLog.billingPeriodStart')
  })

  it('matches a stripe period on the exact stamps', () => {
    const shape = scopeShape({ kind: 'period', period: period({ source: 'stripe' }) })
    expect(shape).toContain('usageLog.billingPeriodStart')
    expect(shape).toContain('usageLog.billingPeriodEnd')
  })

  it('narrows to a workspace in every window shape', () => {
    // Each branch returns its own array, so a narrowing added to only one of them is a
    // drill-down that quietly reports the whole organization under the other two.
    const windows = [
      { kind: 'period', period: period({ source: 'stripe' }) },
      {
        kind: 'period',
        period: period({ source: 'reporting', anchorDate: '2026-08-01', interval: 'month' }),
      },
      {
        kind: 'range',
        from: new Date('2026-08-01T00:00:00.000Z'),
        to: new Date('2026-08-08T00:00:00.000Z'),
      },
    ] as const

    for (const window of windows) {
      expect(JSON.stringify(buildUsageAnalyticsScope(ENTITY, window, 'ws-1'))).toContain(
        'usageLog.workspaceId'
      )
    }
  })
})

describe('usageWindowLedgerFilter', () => {
  it('matches a stripe period on the stamps, as the aggregate does', () => {
    // Filtering this window on `created_at` instead selects a different set — rows
    // created inside the period but stamped to another, and vice versa — so the event
    // list and the CSV covered different rows than the totals above them.
    const filter = usageWindowLedgerFilter({ kind: 'period', period: period({ source: 'stripe' }) })
    expect(filter).toEqual({
      billingPeriod: {
        start: new Date('2026-08-01T00:00:00.000Z'),
        end: new Date('2026-09-01T00:00:00.000Z'),
      },
    })
  })

  it('matches a reporting period on created_at, as the aggregate does', () => {
    const filter = usageWindowLedgerFilter({
      kind: 'period',
      period: period({ source: 'reporting', anchorDate: '2026-08-01', interval: 'month' }),
    })
    expect(filter.billingPeriod).toBeUndefined()
    expect(filter.endDateExclusive).toBe(true)
  })

  it('keeps a plain range half-open', () => {
    const from = new Date('2026-08-01T00:00:00.000Z')
    const to = new Date('2026-08-08T00:00:00.000Z')
    expect(usageWindowLedgerFilter({ kind: 'range', from, to })).toEqual({
      startDate: from,
      endDate: to,
      endDateExclusive: true,
    })
  })

  it('branches on the same condition the scope builder does', () => {
    // The two predicates are only in step because they read the same discriminant.
    for (const source of ['reporting', 'stripe', 'default'] as const) {
      const window = { kind: 'period' as const, period: period({ source }) }
      const usesStamps = scopeShape(window).includes('usageLog.billingPeriodStart')
      expect(usageWindowLedgerFilter(window).billingPeriod !== undefined).toBe(usesStamps)
    }
  })
})

describe('resolveUsageAnalyticsWindow', () => {
  const now = new Date('2026-08-20T12:00:00.000Z')

  it('starts a rolling window on the viewer-local hour, so its first segment settles', () => {
    const window = resolveUsageAnalyticsWindow({
      preset: '7d',
      period: period(),
      timezone: 'Asia/Kolkata',
      now: new Date('2026-08-20T12:47:13.250Z'),
    })
    expect(window.kind === 'range' && window.from).toEqual(new Date('2026-08-13T12:30:00.000Z'))
    const [first] = usageWindowSegments(window, 'Asia/Kolkata', {
      now: window.kind === 'range' ? window.to : undefined,
    })
    expect(first?.settled).toBe(true)
  })

  it('derives the previous reporting period from its anchor', () => {
    const window = resolveUsageAnalyticsWindow({
      preset: 'previous-period',
      period: period({ source: 'reporting', anchorDate: '2026-01-15', interval: 'month' }),
      now,
    })
    expect(window.kind).toBe('period')
  })

  it('falls back to an equal-length range when the previous period is not derivable', () => {
    // A stripe period's predecessor lives in Stripe; inventing stamps would match nothing.
    const window = resolveUsageAnalyticsWindow({
      preset: 'previous-period',
      period: period({ source: 'stripe' }),
      now,
    })
    expect(window.kind).toBe('range')
    if (window.kind === 'range') {
      expect(window.to).toEqual(new Date('2026-08-01T00:00:00.000Z'))
      expect(window.from).toEqual(new Date('2026-07-01T00:00:00.000Z'))
    }
  })

  it('makes a custom range half-open so a single day returns that day', () => {
    const window = resolveUsageAnalyticsWindow({
      preset: 'custom',
      period: period(),
      customStart: new Date('2026-08-04T00:00:00.000Z'),
      customEnd: new Date('2026-08-04T00:00:00.000Z'),
      now,
    })
    expect(window).toEqual({
      kind: 'range',
      from: new Date('2026-08-04T00:00:00.000Z'),
      to: new Date('2026-08-05T00:00:00.000Z'),
    })
  })

  it('covers exactly the days the picker emitted, from its bare date bounds', () => {
    // The picker sends `YYYY-MM-DD`, which parses as UTC midnight. It must not send
    // an inclusive `…T23:59:59` wall time: the extra day added below would then land
    // on the *following* day, and every custom range would overrun by 24 hours.
    const window = resolveUsageAnalyticsWindow({
      preset: 'custom',
      period: period(),
      customStart: new Date('2026-06-01'),
      customEnd: new Date('2026-08-31'),
      now,
    })
    expect(window).toEqual({
      kind: 'range',
      from: new Date('2026-06-01T00:00:00.000Z'),
      to: new Date('2026-09-01T00:00:00.000Z'),
    })
  })

  it('refuses a custom range beyond the cap rather than scanning the ledger', () => {
    expect(() =>
      resolveUsageAnalyticsWindow({
        preset: 'custom',
        period: period(),
        customStart: new Date('2026-01-01T00:00:00.000Z'),
        customEnd: new Date('2026-08-01T00:00:00.000Z'),
        now,
      })
    ).toThrow(UsageWindowRangeTooLargeError)
  })

  it('anchors custom bounds on midnight in the viewer calendar, not UTC', () => {
    // The picker offers calendar days. Anchoring on the UTC instant shifted every
    // non-UTC viewer's selection by their offset, and disagreed with the chart,
    // whose buckets are already the viewer's calendar days.
    const window = resolveUsageAnalyticsWindow({
      preset: 'custom',
      period: period(),
      customStart: new Date('2026-08-01'),
      customEnd: new Date('2026-08-31'),
      timezone: 'America/New_York',
      now,
    })
    expect(window.kind).toBe('range')
    if (window.kind === 'range') {
      // Midnight on Aug 1 in New York is 04:00 UTC (EDT, UTC-4).
      expect(window.from.toISOString()).toBe('2026-08-01T04:00:00.000Z')
      expect(window.to.toISOString()).toBe('2026-09-01T04:00:00.000Z')
    }
  })

  it('refuses a range that ends before it starts', () => {
    // Inverted bounds measured a negative span, passed the cap check, and produced a
    // range that matched nothing — indistinguishable from "no usage".
    expect(() =>
      resolveUsageAnalyticsWindow({
        preset: 'custom',
        period: period(),
        customStart: new Date('2026-08-31'),
        customEnd: new Date('2026-08-01'),
        now,
      })
    ).toThrow(UsageWindowRangeInvertedError)
  })

  it('shows a bounded window for a deployment with no subscription', () => {
    // `defaultBillingPeriod()` is the open pair 1970…9999. Rendered as a period it
    // produced 1,000 monthly buckets ending in 2053, stopped only by the densifier's
    // loop guard — reachable on self-hosted, where the panel opens without a plan.
    const window = resolveUsageAnalyticsWindow({
      preset: 'current-period',
      period: period({
        source: 'default',
        start: new Date(0),
        end: new Date(Date.UTC(9999, 11, 31)),
      }),
      now,
    })
    expect(window.kind).toBe('range')
    if (window.kind === 'range') {
      expect(window.to).toEqual(now)
      expect(Math.round((window.to.getTime() - window.from.getTime()) / 86_400_000)).toBe(30)
    }
  })

  it('keeps the viewer timezone when a partial custom range falls back to the current period', () => {
    const window = resolveUsageAnalyticsWindow({
      preset: 'custom',
      period: period({
        source: 'default',
        start: new Date(0),
        end: new Date(Date.UTC(9999, 11, 31)),
      }),
      customStart: new Date('2026-08-04'),
      timezone: 'Asia/Kolkata',
      now: new Date('2026-08-20T12:47:13.250Z'),
    })
    expect(window.kind === 'range' && window.from).toEqual(new Date('2026-07-21T12:30:00.000Z'))
  })

  it('ends an unbounded previous period where the current one starts, on the viewer hour', () => {
    const unbounded = period({
      source: 'default',
      start: new Date(0),
      end: new Date(Date.UTC(9999, 11, 31)),
    })
    const args = {
      period: unbounded,
      timezone: 'Asia/Kolkata',
      now: new Date('2026-08-20T12:47:13.250Z'),
    }
    const current = resolveUsageAnalyticsWindow({ ...args, preset: 'current-period' })
    const previous = resolveUsageAnalyticsWindow({ ...args, preset: 'previous-period' })
    expect(current.kind === 'range' && previous.kind === 'range').toBe(true)
    if (current.kind !== 'range' || previous.kind !== 'range') return
    expect(previous.to).toEqual(current.from)
    expect(previous.from).toEqual(new Date('2026-06-21T12:30:00.000Z'))
  })

  it('steps an unbounded period back by the display window, not by its own length', () => {
    const window = resolveUsageAnalyticsWindow({
      preset: 'previous-period',
      period: period({
        source: 'default',
        start: new Date(0),
        end: new Date(Date.UTC(9999, 11, 31)),
      }),
      now,
    })
    expect(window.kind).toBe('range')
    if (window.kind === 'range') {
      // Not 1970-minus-eight-millennia, which is what deriving it from the span gave.
      expect(window.from.getUTCFullYear()).toBe(2026)
    }
  })
})

describe('resolveUsageBucket', () => {
  const from = new Date('2026-01-01T00:00:00.000Z')

  it('keeps daily bars for the maximum range across a DST transition', () => {
    // 92 calendar days spanning the autumn fall-back is 92 days and one hour. Ceiling
    // that called it 93 and silently demoted the longest legal custom range to weekly
    // bars — a granularity change with no cause the reader could see.
    const dstSpan = {
      kind: 'range' as const,
      from,
      to: new Date(from.getTime() + 92 * 86_400_000 + 3_600_000),
    }
    expect(resolveUsageBucket(dstSpan)).toBe('day')
    // A genuinely longer range still steps up.
    expect(
      resolveUsageBucket({ kind: 'range', from, to: new Date(from.getTime() + 93 * 86_400_000) })
    ).toBe('week')
  })
})

describe('densifyUsageSeries', () => {
  const window = {
    kind: 'range' as const,
    from: new Date('2026-08-01T00:00:00.000Z'),
    to: new Date('2026-08-04T00:00:00.000Z'),
  }

  it('fills empty buckets with zero rather than omitting them', () => {
    // A period with no usage must draw a flat zero line; "No data" reads as a failure.
    const points = densifyUsageSeries(
      [['2026-08-02', [{ key: 'workflow', cost: 1.5, events: 3 }]]],
      window,
      'day',
      'UTC'
    )
    expect(points).toHaveLength(3)
    expect(points.map((p) => p.cost)).toEqual([0, 1.5, 0])
    expect(points.map((p) => p.events)).toEqual([0, 3, 0])
  })

  it('sums a bucket to the same cost as the headline, without a floating-point tail', () => {
    // Added in this order these come to 0.5824999999999999, half a credit short of rounding up.
    const days: [string, { key: string; cost: number; events: number }[]][] = [
      ['2026-08-02', [0.01, 0.57, 0.0025].map((cost) => ({ key: 'workflow', cost, events: 1 }))],
    ]
    expect(densifyUsageSeries(days, window, 'day', 'UTC')[1].cost).toBe(0.5825)
    expect(usageDaysCost(days)).toBe(0.5825)
  })

  it('emits an empty series for a zero-length window instead of looping', () => {
    expect(
      densifyUsageSeries([], { kind: 'range', from: window.from, to: window.from }, 'day', 'UTC')
    ).toEqual([])
  })

  it('keys days by the viewer calendar, not UTC', () => {
    // Auckland is UTC+12, so the window's final instant is already the next local
    // day. Walking UTC dates dropped that bucket: its cost stayed in the headline
    // while its bar was never drawn.
    const points = densifyUsageSeries(
      [['2026-08-04', [{ key: 'workflow', cost: 5, events: 1 }]]],
      window,
      'day',
      'Pacific/Auckland'
    )
    const keys = points.map((p) => p.timestamp.slice(0, 10))
    expect(keys).toEqual(['2026-08-01', '2026-08-02', '2026-08-03', '2026-08-04'])
    expect(points.at(-1)?.cost).toBe(5)
  })

  it('sums days into weeks that start on Monday', () => {
    // Reachable through an annual enterprise period, which resolves to `week` and can
    // start mid-week.
    const points = densifyUsageSeries(
      [
        ['2026-08-15', [{ key: 'workflow', cost: 4, events: 1 }]],
        ['2026-08-16', [{ key: 'copilot', cost: 5, events: 3 }]],
      ],
      // 2026-08-15 is a Saturday; its ISO week starts Monday 2026-08-10.
      {
        kind: 'range',
        from: new Date('2026-08-15T00:00:00.000Z'),
        to: new Date('2026-08-29T00:00:00.000Z'),
      },
      'week',
      'UTC'
    )
    expect(points.map((p) => p.timestamp.slice(0, 10))).toEqual([
      '2026-08-10',
      '2026-08-17',
      '2026-08-24',
    ])
    expect(points[0].cost).toBe(9)
  })

  it('sums days into months that start on the first', () => {
    const points = densifyUsageSeries(
      [['2026-09-20', [{ key: 'workflow', cost: 3, events: 2 }]]],
      {
        kind: 'range',
        from: new Date('2026-08-15T00:00:00.000Z'),
        to: new Date('2026-10-15T00:00:00.000Z'),
      },
      'month',
      'UTC'
    )
    expect(points.map((p) => p.timestamp.slice(0, 10))).toEqual([
      '2026-08-01',
      '2026-09-01',
      '2026-10-01',
    ])
    expect(points[1].cost).toBe(3)
  })
})

describe('foldUsageBreakdown', () => {
  const rows = [
    { key: 'a', cost: '5', events: 5 },
    { key: 'b', cost: '3', events: 3 },
    { key: 'c', cost: '2', events: 2 },
  ]
  const labelFor = (key: string | null) => key ?? 'Unattributed'

  it('reconciles visible rows plus the remainder to the total', () => {
    const fold = foldUsageBreakdown(rows, 10, labelFor, 2)
    const visible = fold.rows.reduce((sum, row) => sum + row.cost, 0)
    expect(visible + fold.other.cost).toBeCloseTo(fold.totalCost, 8)
    expect(fold.other.rowCount).toBe(1)
  })

  it('decides a tie at the cutoff by key, then orders the kept rows by label', () => {
    const tied = [
      { key: 'k3', cost: '1', events: 1 },
      { key: 'k1', cost: '1', events: 1 },
      { key: 'k2', cost: '1', events: 1 },
    ]
    const names: Record<string, string> = { k1: 'Zed', k2: 'Ada', k3: 'Bo' }
    const fold = foldUsageBreakdown(tied, 3, (key) => names[key ?? ''] ?? '', 2)
    expect(fold.rows.map((row) => row.label)).toEqual(['Ada', 'Zed'])
    expect(fold.other.rowCount).toBe(1)
  })

  it('computes share against the window total, not the visible subset', () => {
    // Sharing against the visible rows would make a truncated list read as 100%.
    const fold = foldUsageBreakdown(rows, 10, labelFor, 1)
    expect(fold.rows[0].share).toBeCloseTo(0.5, 8)
  })

  it('yields zero shares when nothing was spent, without dividing by zero', () => {
    const fold = foldUsageBreakdown([{ key: 'a', cost: '0', events: 2 }], 0, labelFor, 5)
    expect(fold.rows[0].share).toBe(0)
  })

  it('measures share in the ranking unit, so a zero-cost list still draws bars', () => {
    // BYOK ranks by a cost that is zero for every row, so a cost-based share is 0/0
    // for all of them and every bar renders at the same minimum width.
    const byokRows = [
      { key: 'gpt-4o', cost: '0', events: 1, inputTokens: 100, outputTokens: 50 },
      { key: 'claude', cost: '0', events: 1, inputTokens: 700, outputTokens: 300 },
      { key: 'gemini', cost: '0', events: 1, inputTokens: 20, outputTokens: 5 },
    ]
    const fold = foldUsageBreakdown(byokRows, 0, labelFor, 3, 'tokens')
    // Share is measured in the ranking unit, or every BYOK bar renders identical:
    // a cost-based share is 0/0 for every provider.
    expect(fold.rows.map((row) => row.share)).toEqual([1000 / 1175, 150 / 1175, 25 / 1175])
  })

  it('carries the omitted rows tokens, so a zero-cost dimension still adds up', () => {
    const byokRows = [
      { key: 'gpt-4o', cost: '0', events: 1, inputTokens: 100, outputTokens: 50 },
      { key: 'claude', cost: '0', events: 1, inputTokens: 700, outputTokens: 300 },
      { key: 'gemini', cost: '0', events: 1, inputTokens: 20, outputTokens: 5 },
    ]
    const fold = foldUsageBreakdown(byokRows, 0, labelFor, 1, 'tokens')
    // Ranked by tokens, so the biggest provider is the one shown...
    expect(fold.rows.map((row) => row.id)).toEqual(['claude'])
    // ...and the tail's tokens are still accounted for rather than hidden.
    expect(fold.other.rowCount).toBe(2)
    expect(fold.other.tokens).toBe(175)
  })
})

describe('mergeRowsByKey', () => {
  it('collapses sources that share a display label', () => {
    // The ledger stores `copilot` and `workspace-chat` separately but both render as
    // "Sim Chat", so grouping on the raw column alone shipped the label twice with the
    // usage split between the rows — and ranked both below their true position.
    const merged = mergeRowsByKey(
      [
        { key: 'copilot', cost: '0.0295', events: 2 },
        { key: 'workspace-chat', cost: '23.3967', events: 40 },
        { key: 'workflow', cost: '0.9333', events: 130 },
      ],
      (key) => (key === 'copilot' || key === 'workspace-chat' ? 'sim-chat' : key)
    )

    expect(merged).toHaveLength(2)
    const simChat = merged.find((row) => row.key === 'sim-chat')
    expect(Number(simChat?.cost)).toBeCloseTo(23.4262, 8)
    expect(simChat?.events).toBe(42)
  })

  it('sums token columns alongside cost', () => {
    const merged = mergeRowsByKey(
      [
        { key: 'claude-opus-4.8', cost: '1', events: 1, inputTokens: 100, outputTokens: 10 },
        { key: 'claude-sonnet-4', cost: '2', events: 3, inputTokens: 50, outputTokens: 5 },
      ],
      () => 'anthropic'
    )

    expect(merged).toEqual([
      { key: 'anthropic', cost: 3, events: 4, inputTokens: 150, outputTokens: 15 },
    ])
  })
})

describe('usageWindowSegments', () => {
  const range = (from: string, to: string) =>
    ({ kind: 'range', from: new Date(from), to: new Date(to) }) as const

  it('keeps settled whole days whole and cuts everything else at the hour', () => {
    const segments = usageWindowSegments(
      range('2026-03-01T22:00:00.000Z', '2026-03-04T02:30:00.000Z'),
      'UTC',
      { now: new Date('2026-03-04T02:30:00.000Z') }
    )
    expect(segments.map(({ key, settled }) => [key, settled])).toEqual([
      ['2026-03-01T22', true],
      ['2026-03-01T23', true],
      ['2026-03-02', true],
      // Ended at midnight, less than the settle lag ago: still open, so cut at hours.
      ...Array.from({ length: 24 }, (_, hour) => [
        `2026-03-03T${String(hour).padStart(2, '0')}`,
        hour <= 22,
      ]),
      ['2026-03-04T00', false],
      ['2026-03-04T01', false],
      ['2026-03-04T02', false],
    ])
    expect(segments.at(-1)?.to.toISOString()).toBe('2026-03-04T02:30:00.000Z')
  })

  it('tiles the window with no gap or overlap', () => {
    const window = range('2026-03-01T05:17:00.000Z', '2026-03-05T11:42:00.000Z')
    const segments = usageWindowSegments(window, 'Asia/Kolkata', {
      now: new Date('2026-03-05T12:00:00Z'),
    })
    expect(segments[0]?.from).toEqual(window.from)
    expect(segments.at(-1)?.to).toEqual(window.to)
    for (let index = 1; index < segments.length; index++) {
      expect(segments[index]?.from).toEqual(segments[index - 1]?.to)
    }
  })

  it('stops a period still running at now instead of cutting its future into hours', () => {
    const now = new Date('2026-01-03T10:30:00.000Z')
    const segments = usageWindowSegments(
      range('2026-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'),
      'UTC',
      { now }
    )
    expect(segments.at(-1)).toMatchObject({ key: '2026-01-03T10', to: now, settled: false })
    expect(segments).toHaveLength(2 + 11)
  })

  it('settles an hour only once the lag after it has passed', () => {
    const window = range('2026-03-01T00:00:00.000Z', '2026-03-01T01:00:00.000Z')
    const hourEnd = new Date('2026-03-01T01:00:00.000Z').getTime()
    const settledAt = (now: number) =>
      usageWindowSegments(window, 'UTC', { now: new Date(now) })[0]?.settled
    expect(settledAt(hourEnd + USAGE_SETTLE_MS - 1)).toBe(false)
    expect(settledAt(hourEnd + USAGE_SETTLE_MS)).toBe(true)
  })

  it('settles a DST day only whole, since its hour labels are ambiguous', () => {
    const window = range('2026-11-01T07:00:00.000Z', '2026-11-02T08:00:00.000Z')
    const during = usageWindowSegments(window, 'America/Los_Angeles', {
      now: new Date('2026-11-01T20:00:00Z'),
    })
    expect(during.every((segment) => segment.key.includes('T') && !segment.settled)).toBe(true)

    const after = usageWindowSegments(window, 'America/Los_Angeles', {
      now: new Date('2026-11-03T00:00:00Z'),
    })
    expect(after.map(({ key, settled }) => [key, settled])).toEqual([['2026-11-01', true]])
  })

  it('gives a settled spring-forward day its 23 hours as one segment', () => {
    const segments = usageWindowSegments(
      range('2026-03-08T08:00:00.000Z', '2026-03-10T07:00:00.000Z'),
      'America/Los_Angeles',
      { now: new Date('2026-04-01T00:00:00.000Z') }
    )
    expect(segments.map(({ key }) => key)).toEqual(['2026-03-08', '2026-03-09'])
    expect(segments[0]?.to.getTime() - (segments[0]?.from.getTime() ?? 0)).toBe(23 * 3_600_000)
  })
})

describe('sumUsageDays', () => {
  const days: [string, { key: string; cost: number; events: number }[]][] = [
    [
      '2026-01-01',
      [
        { key: 'a', cost: 1, events: 1 },
        { key: 'byok', cost: 0, events: 4 },
      ],
    ],
    [
      '2026-01-02',
      [
        { key: 'a', cost: 0.5, events: 2 },
        { key: 'byok', cost: 0, events: 1 },
      ],
    ],
  ]

  it('sums each key across days', () => {
    expect(sumUsageDays(days, { billedOnly: false })).toEqual([
      { key: 'a', cost: 1.5, events: 3 },
      { key: 'byok', cost: 0, events: 5 },
    ])
  })

  it('drops a group only when its whole window is unbilled', () => {
    expect(sumUsageDays(days, { billedOnly: true }).map((row) => row.key)).toEqual(['a'])
  })
})

describe('resolveComparisonWindow', () => {
  it('compares a rolling range with the same span just before it', () => {
    const window = {
      kind: 'range',
      from: new Date('2026-08-01T00:00:00.000Z'),
      to: new Date('2026-08-31T00:00:00.000Z'),
    } as const
    expect(resolveComparisonWindow('30d', window, period())).toEqual({
      kind: 'range',
      from: new Date('2026-07-02T00:00:00.000Z'),
      to: new Date('2026-08-01T00:00:00.000Z'),
    })
  })
})

describe('resolveUsageCalendarWindow', () => {
  it.each([
    ['2026-03-09T06:30:00.000Z', 'America/Los_Angeles', '2025-03-09T08:00:00.000Z', '2026-03-08'],
    ['2024-03-01T00:00:00.000Z', 'UTC', '2023-03-03T00:00:00.000Z', '2024-03-01'],
    ['2026-01-01T11:00:00.000Z', 'Pacific/Kiritimati', '2025-01-02T10:00:00.000Z', '2026-01-02'],
  ])(
    'keeps 365 calendar days across DST, leap years and midnight (%s, %s)',
    (instant, timezone, start, lastDay) => {
      const window = resolveUsageCalendarWindow(timezone, new Date(instant))
      const days = usageBucketTimestamps(window, 'day', timezone)
      expect(window.from.toISOString()).toBe(start)
      expect(days).toHaveLength(365)
      expect(new Set(days).size).toBe(365)
      expect(days[364]).toBe(`${lastDay}T00:00:00`)
    }
  )
})
