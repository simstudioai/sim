import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { billingCoreMock, billingCoreMockFns } from '@sim/testing/mocks/billing-core.mock'
import { billingOutboxHandlersMock } from '@sim/testing/mocks/billing-outbox-handlers.mock'
import {
  billingPlanHelpersMock,
  billingPlanHelpersMockFns,
} from '@sim/testing/mocks/billing-plan-helpers.mock'
import {
  billingSubscriptionUtilsMock,
  billingSubscriptionUtilsMockFns,
} from '@sim/testing/mocks/billing-subscription-utils.mock'
import {
  billingUsageLogMock,
  billingUsageLogMockFns,
} from '@sim/testing/mocks/billing-usage-log.mock'
import {
  dbChainMockFns,
  drizzleOrmMock,
  queueTableRows,
  resetDbChainMock,
} from '@sim/testing/mocks/database.mock'
import { outboxServiceMock, outboxServiceMockFns } from '@sim/testing/mocks/outbox-service.mock'
import { posthogServerMock, posthogServerMockFns } from '@sim/testing/mocks/posthog-server.mock'
import { schemaMock } from '@sim/testing/mocks/schema.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockComputeWeeklyRefreshConsumed, mockResolveSubscriptionUsagePeriod } = vi.hoisted(() => ({
  mockComputeWeeklyRefreshConsumed: vi.fn(),
  mockResolveSubscriptionUsagePeriod: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)

vi.mock('@/lib/billing/core/billing', () => billingCoreMock)

vi.mock('@/lib/billing/core/reporting-period', () => ({
  resolveSubscriptionUsagePeriod: mockResolveSubscriptionUsagePeriod,
}))

vi.mock('@/lib/billing/core/usage-log', () => billingUsageLogMock)

vi.mock('@/lib/billing/credits/weekly-refresh', () => ({
  computeWeeklyRefreshConsumed: mockComputeWeeklyRefreshConsumed,
}))

vi.mock('@/lib/billing/plan-helpers', () => billingPlanHelpersMock)

vi.mock('@/lib/billing/subscriptions/utils', () => billingSubscriptionUtilsMock)

vi.mock('@/lib/billing/webhooks/outbox-handlers', () => billingOutboxHandlersMock)

vi.mock('@/lib/core/outbox/service', () => outboxServiceMock)

vi.mock('@/lib/posthog/server', () => posthogServerMock)

import {
  claimTerminalPeriod,
  closeElapsedBillingPeriod,
  closeElapsedPeriodBeforeDeletion,
  isSubscriptionCycleCloseCurrent,
  sweepBillingCycleCloses,
} from '@/lib/billing/cycle-close'

const mockRecordAudit = auditMockFns.mockRecordAudit
const mockEnqueueOutboxEvent = outboxServiceMockFns.mockEnqueueOutboxEvent
const mockComputeOrgOverageAmount = billingCoreMockFns.mockComputeOrgOverageAmount
const mockIsSubscriptionOrgScoped = billingCoreMockFns.mockIsSubscriptionOrgScoped
const mockGetStampedPeriodRangeUsageCostByUser =
  billingUsageLogMockFns.mockGetStampedPeriodRangeUsageCostByUser
const mockGetPlanPricing = billingSubscriptionUtilsMockFns.mockGetPlanPricing
const mockGetPlanWeeklyRefreshDollars = billingPlanHelpersMockFns.mockGetPlanWeeklyRefreshDollars
const mockIsEnterprise = billingPlanHelpersMockFns.mockIsEnterprise
const mockIsFree = billingPlanHelpersMockFns.mockIsFree
const mockCaptureServerEvent = posthogServerMockFns.mockCaptureServerEvent

type SubInput = Parameters<typeof closeElapsedBillingPeriod>[0]

const PERIOD_START = new Date('2026-08-01T00:00:00.000Z')
const PREV_PERIOD_START = new Date('2026-07-01T00:00:00.000Z')

/**
 * The grace gate and lagging checks compare fixed period boundaries against
 * `Date.now()`, so the suite pins the clock to stay hermetic on any host date.
 */
const FROZEN_NOW = new Date('2026-08-15T00:00:00.000Z')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(FROZEN_NOW)
})

afterAll(() => {
  vi.useRealTimers()
})

function subRow(overrides: Partial<Record<string, unknown>> = {}): SubInput {
  return {
    id: 'sub-1',
    plan: 'team',
    referenceId: 'org-1',
    stripeCustomerId: 'cus_1',
    stripeSubscriptionId: 'sub_stripe_1',
    status: 'active',
    periodStart: PERIOD_START,
    periodEnd: new Date('2026-09-01T00:00:00.000Z'),
    billingInterval: 'month',
    metadata: null,
    lastClosedPeriodStart: PREV_PERIOD_START,
    ...overrides,
  } as SubInput
}

/**
 * Queues the org close's reads in table order: member roster, in-tx member
 * userStats lock, organization credit row, subscription marker re-read, the
 * under-lock roster revalidation, and the tracker userStats row.
 */
function queueOrgCloseReads({
  members = [{ userId: 'owner-1', role: 'owner' }],
  orgRow = { creditBalance: '0' },
  markerRow = { lastClosedPeriodStart: PREV_PERIOD_START },
  lockedRoster = members,
  trackerRow = { billedOverageThisPeriod: '0', creditBalance: '0' },
}: {
  members?: { userId: string; role: string }[]
  orgRow?: Record<string, unknown>
  markerRow?: Record<string, unknown>
  lockedRoster?: { userId: string; role: string }[]
  trackerRow?: Record<string, unknown>
} = {}) {
  queueTableRows(schemaMock.member, members)
  queueTableRows(schemaMock.userStats, [])
  queueTableRows(schemaMock.organization, [orgRow])
  queueTableRows(schemaMock.subscription, [markerRow])
  queueTableRows(schemaMock.member, lockedRoster)
  queueTableRows(schemaMock.userStats, [trackerRow])
}

describe('closeElapsedBillingPeriod', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockIsSubscriptionOrgScoped.mockResolvedValue(true)
    mockIsEnterprise.mockReturnValue(false)
    mockIsFree.mockReturnValue(false)
    mockResolveSubscriptionUsagePeriod.mockReturnValue(null)
    mockGetPlanWeeklyRefreshDollars.mockReturnValue(10)
    mockGetPlanPricing.mockReturnValue({ basePrice: 40 })
    mockComputeWeeklyRefreshConsumed.mockResolvedValue(0)
    mockGetStampedPeriodRangeUsageCostByUser.mockResolvedValue(new Map([['owner-1', 150]]))
    mockComputeOrgOverageAmount.mockResolvedValue({
      effectiveUsage: 150,
      baseSubscriptionAmount: 80,
      weeklyRefreshDeduction: 0,
      totalOverage: 70,
    })
    dbChainMockFns.returning.mockResolvedValue([{ id: 'sub-1' }])
  })

  afterAll(() => {
    resetDbChainMock()
  })

  it('closes a team period: bills the remainder, resets trackers, and claims the marker', async () => {
    queueOrgCloseReads()

    const result = await closeElapsedBillingPeriod(subRow())

    expect(result.status).toBe('closed')
    expect(result.overageBilled).toBe(70)

    expect(mockComputeOrgOverageAmount).toHaveBeenCalledWith(
      expect.objectContaining({
        subscription: expect.objectContaining({ plan: 'team', seats: null, metadata: null }),
        periodStart: PREV_PERIOD_START,
        periodEnd: PERIOD_START,
        organizationId: 'org-1',
        pooledLedgerUsage: 150,
      })
    )

    expect(mockEnqueueOutboxEvent).toHaveBeenCalledTimes(1)
    const [, eventType, payload] = mockEnqueueOutboxEvent.mock.calls[0]
    expect(eventType).toBe('stripe.threshold-overage-invoice')
    expect(payload).toMatchObject({
      customerId: 'cus_1',
      stripeSubscriptionId: 'sub_stripe_1',
      amountCents: 7000,
      invoiceIdemKeyStem: `cycle-close-overage:sub-1:${PERIOD_START.toISOString()}:invoice`,
      metadata: expect.objectContaining({ type: 'overage_billing', organizationId: 'org-1' }),
    })

    // Member row locks are acquired in sorted order so parallel closes of
    // organizations sharing a member cannot deadlock.
    expect(drizzleOrmMock.asc).toHaveBeenCalledWith(schemaMock.userStats.userId)

    // Bookkeeping: last-period CASE write + billedOverage reset on member rows.
    const bookkeepingSet = dbChainMockFns.set.mock.calls.find(
      (call) => (call[0] as Record<string, unknown>).billedOverageThisPeriod === '0'
    )?.[0] as Record<string, unknown>
    expect(bookkeepingSet).toBeDefined()
    expect(
      (bookkeepingSet.lastPeriodCost as { toSQL?: () => { sql: string } })?.toSQL?.().sql
    ).toContain('CASE')

    // Marker claim committed in the same transaction.
    const markerSet = dbChainMockFns.set.mock.calls.find(
      (call) => (call[0] as Record<string, unknown>).lastClosedPeriodStart instanceof Date
    )
    expect(markerSet).toBeDefined()
    expect(dbChainMockFns.transaction).toHaveBeenCalledTimes(1)
    expect(mockRecordAudit).toHaveBeenCalledTimes(1)
    expect(mockCaptureServerEvent).toHaveBeenCalledTimes(1)
  })

  it('defers the close inside the settlement grace after a rollover', async () => {
    // A run whose frozen attribution predates the rollover could still insert
    // elapsed-period rows; the close waits until sums are final.
    const result = await closeElapsedBillingPeriod(
      subRow({
        periodStart: new Date(Date.now() - 60_000),
        lastClosedPeriodStart: new Date(Date.now() - 60_000 - 31 * 24 * 60 * 60 * 1000),
      })
    )

    expect(result.status).toBe('skipped')
    expect(dbChainMockFns.transaction).not.toHaveBeenCalled()
    expect(mockGetStampedPeriodRangeUsageCostByUser).not.toHaveBeenCalled()
  })

  it('defers the close when overage is due but Stripe identifiers are missing', async () => {
    const result = await closeElapsedBillingPeriod(subRow({ stripeCustomerId: null }))

    expect(result.status).toBe('skipped')
    // No marker claim, no money, no bookkeeping — the sweep retries next run.
    expect(dbChainMockFns.transaction).not.toHaveBeenCalled()
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
    expect(mockEnqueueOutboxEvent).not.toHaveBeenCalled()
  })

  it('derives the closed window from the ledger period stamps when they drift from calendar math', async () => {
    // Rows for the elapsed period are stamped starting Jul 3 (anchor drift)
    // while the marker sits at Jul 1: only the stamp lookup can produce the
    // Jul 3 bound — calendar math (periodStart minus one interval) would keep
    // the window at Jul 1.
    const stampedPrevStart = new Date('2026-07-03T00:00:00.000Z')
    queueTableRows(schemaMock.usageLog, [{ start: stampedPrevStart }])
    queueOrgCloseReads()

    await closeElapsedBillingPeriod(subRow({ lastClosedPeriodStart: PREV_PERIOD_START }))

    expect(mockComputeOrgOverageAmount).toHaveBeenCalledWith(
      expect.objectContaining({ periodStart: stampedPrevStart, periodEnd: PERIOD_START })
    )
  })

  it('defers the close when overage is due but the organization has no owner', async () => {
    mockGetStampedPeriodRangeUsageCostByUser.mockResolvedValue(new Map([['departed-1', 150]]))
    // Member roster has no owner-role row.
    queueTableRows(schemaMock.member, [{ userId: 'member-1', role: 'member' }])

    const result = await closeElapsedBillingPeriod(subRow())

    expect(result.status).toBe('skipped')
    expect(dbChainMockFns.transaction).not.toHaveBeenCalled()
    expect(mockEnqueueOutboxEvent).not.toHaveBeenCalled()
  })

  it('bills departed members through the pooled entity sums, not a roster', async () => {
    // 'departed-1' has org-attributed rows in the closed period but no member
    // row anymore; the pooled sum carries them, and the entity-scoped refresh
    // inside computeOrgOverageAmount offsets them identically — no actor list
    // is passed anywhere.
    mockGetStampedPeriodRangeUsageCostByUser.mockResolvedValue(
      new Map([
        ['owner-1', 100],
        ['departed-1', 50],
      ])
    )
    queueOrgCloseReads()

    await closeElapsedBillingPeriod(subRow())

    expect(mockComputeOrgOverageAmount).toHaveBeenCalledWith(
      expect.objectContaining({
        subscription: expect.objectContaining({ plan: 'team', seats: null, metadata: null }),
        periodStart: PREV_PERIOD_START,
        periodEnd: PERIOD_START,
        organizationId: 'org-1',
        pooledLedgerUsage: 150,
      })
    )
  })

  it('subtracts the current period tracker from the final overage', async () => {
    queueOrgCloseReads({ trackerRow: { billedOverageThisPeriod: '30', creditBalance: '0' } })

    const result = await closeElapsedBillingPeriod(subRow())

    expect(result.status).toBe('closed')
    expect(result.overageBilled).toBe(40)
    const [, , payload] = mockEnqueueOutboxEvent.mock.calls[0]
    expect(payload).toMatchObject({ amountCents: 4000 })
  })

  it('ignores the stale tracker when the close skipped forgiven periods', async () => {
    // Marker two intervals back: the close forgives the older period and
    // bills [Jul 1, Aug 1) only. The tracker's collections belong to the
    // period that began at the marker, so none of them offset this close.
    const staleMarker = new Date('2026-05-01T00:00:00.000Z')
    queueOrgCloseReads({
      markerRow: { lastClosedPeriodStart: staleMarker },
      trackerRow: { billedOverageThisPeriod: '30', creditBalance: '0' },
    })

    const result = await closeElapsedBillingPeriod(subRow({ lastClosedPeriodStart: staleMarker }))

    expect(result.status).toBe('closed')
    expect(result.overageBilled).toBe(70)
    const [, , payload] = mockEnqueueOutboxEvent.mock.calls[0]
    expect(payload).toMatchObject({ amountCents: 7000 })
  })

  it('applies organization credits before invoicing and skips Stripe when covered', async () => {
    queueOrgCloseReads({ orgRow: { creditBalance: '100' } })
    queueTableRows(schemaMock.organization, [{ balance: '100' }])

    const result = await closeElapsedBillingPeriod(subRow())

    expect(result.status).toBe('closed')
    expect(result.creditsApplied).toBe(70)
    expect(result.overageBilled).toBe(0)
    expect(mockEnqueueOutboxEvent).not.toHaveBeenCalled()
    expect(mockRecordAudit).toHaveBeenCalledTimes(1)
  })

  it('subtracts overage already collected by threshold billing', async () => {
    queueOrgCloseReads({ trackerRow: { billedOverageThisPeriod: '70', creditBalance: '0' } })

    const result = await closeElapsedBillingPeriod(subRow())

    expect(result.status).toBe('closed')
    expect(result.overageBilled).toBe(0)
    expect(mockEnqueueOutboxEvent).not.toHaveBeenCalled()
    expect(mockRecordAudit).not.toHaveBeenCalled()
  })

  it('defers when the organization roster changed between preflight and the locked transaction', async () => {
    queueOrgCloseReads({
      lockedRoster: [
        { userId: 'owner-1', role: 'member' },
        { userId: 'member-2', role: 'owner' },
      ],
    })

    const result = await closeElapsedBillingPeriod(subRow())

    expect(result.status).toBe('skipped')
    expect(mockEnqueueOutboxEvent).not.toHaveBeenCalled()
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('no-ops when a concurrent closer already advanced the marker', async () => {
    queueOrgCloseReads({ markerRow: { lastClosedPeriodStart: PERIOD_START } })

    const result = await closeElapsedBillingPeriod(subRow())

    expect(result.status).toBe('already-closed')
    expect(mockEnqueueOutboxEvent).not.toHaveBeenCalled()
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('books enterprise periods without collecting money', async () => {
    mockIsEnterprise.mockReturnValue(true)
    queueOrgCloseReads()

    const result = await closeElapsedBillingPeriod(subRow({ plan: 'enterprise' }))

    expect(result.status).toBe('closed')
    expect(result.overageBilled).toBe(0)
    expect(mockComputeOrgOverageAmount).not.toHaveBeenCalled()
    expect(mockEnqueueOutboxEvent).not.toHaveBeenCalled()
    // Bookkeeping still writes last-period sums.
    const bookkeepingSet = dbChainMockFns.set.mock.calls.find(
      (call) => (call[0] as Record<string, unknown>).billedOverageThisPeriod === '0'
    )
    expect(bookkeepingSet).toBeDefined()
  })

  it('only advances the marker for enterprise orgs on reporting anchors', async () => {
    mockIsEnterprise.mockReturnValue(true)
    mockResolveSubscriptionUsagePeriod.mockReturnValue({ source: 'reporting' })

    const result = await closeElapsedBillingPeriod(
      subRow({ plan: 'enterprise', metadata: { reportingPeriodAnchorDate: '2026-05-01' } })
    )

    expect(result.status).toBe('closed')
    expect(mockGetStampedPeriodRangeUsageCostByUser).not.toHaveBeenCalled()
    expect(mockEnqueueOutboxEvent).not.toHaveBeenCalled()
  })

  it('closes a personal subscription against the user ledger', async () => {
    mockIsSubscriptionOrgScoped.mockResolvedValue(false)
    mockGetStampedPeriodRangeUsageCostByUser.mockResolvedValue(new Map([['user-1', 90]]))
    // Personal reads: in-tx userStats lock, marker re-read, tracker row.
    queueTableRows(schemaMock.userStats, [])
    queueTableRows(schemaMock.subscription, [{ lastClosedPeriodStart: PREV_PERIOD_START }])
    queueTableRows(schemaMock.userStats, [{ billedOverageThisPeriod: '0', creditBalance: '0' }])

    const result = await closeElapsedBillingPeriod(
      subRow({ plan: 'pro', referenceId: 'user-1', stripeCustomerId: 'cus_user' })
    )

    expect(result.status).toBe('closed')
    // 90 ledger - 0 refresh - 40 base = 50 overage
    expect(result.overageBilled).toBe(50)
    expect(mockComputeOrgOverageAmount).not.toHaveBeenCalled()
    expect(mockEnqueueOutboxEvent).toHaveBeenCalledTimes(1)
  })
})

describe('closeElapsedPeriodBeforeDeletion', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockIsSubscriptionOrgScoped.mockResolvedValue(true)
    mockIsEnterprise.mockReturnValue(false)
    mockIsFree.mockReturnValue(false)
    mockResolveSubscriptionUsagePeriod.mockReturnValue(null)
    mockGetPlanWeeklyRefreshDollars.mockReturnValue(10)
    mockGetPlanPricing.mockReturnValue({ basePrice: 40 })
    mockComputeWeeklyRefreshConsumed.mockResolvedValue(0)
    mockGetStampedPeriodRangeUsageCostByUser.mockResolvedValue(new Map([['owner-1', 150]]))
    mockComputeOrgOverageAmount.mockResolvedValue({
      effectiveUsage: 150,
      baseSubscriptionAmount: 80,
      weeklyRefreshDeduction: 0,
      totalOverage: 70,
    })
    dbChainMockFns.returning.mockResolvedValue([{ id: 'sub-1' }])
  })

  it('closes a lagging period with the settlement grace bypassed', async () => {
    // Rollover 30 minutes ago — inside the grace the sweep would honor. The
    // deletion path cannot wait: no later sweep revisits a canceled sub, so
    // it settles the elapsed period now with whatever rows have landed.
    const recentRollover = new Date(Date.now() - 30 * 60 * 1000)
    queueTableRows(schemaMock.subscription, [subRow({ periodStart: recentRollover })])
    queueOrgCloseReads()

    await closeElapsedPeriodBeforeDeletion('sub-1')

    expect(mockEnqueueOutboxEvent).toHaveBeenCalledTimes(1)
    const markerSet = dbChainMockFns.set.mock.calls.find(
      (call) => (call[0] as Record<string, unknown>).lastClosedPeriodStart instanceof Date
    )
    expect(markerSet).toBeDefined()
  })
})

describe('claimTerminalPeriod', () => {
  beforeEach(() => {
    resetDbChainMock()
    dbChainMockFns.returning.mockResolvedValue([{ id: 'sub-1' }])
  })

  it('reports a lagging marker without jumping it, so the caller can close and re-claim', async () => {
    queueTableRows(schemaMock.subscription, [
      {
        periodStart: PERIOD_START,
        periodEnd: new Date('2026-09-01T00:00:00.000Z'),
        lastClosedPeriodStart: PREV_PERIOD_START,
      },
    ])

    const terminal = await claimTerminalPeriod('sub-1')

    expect(terminal.markerWasCurrent).toBe(false)
    expect(dbChainMockFns.set).not.toHaveBeenCalled()
  })

  it('seals a lagging marker on request, forgiving the unclosed period loudly', async () => {
    queueTableRows(schemaMock.subscription, [
      {
        periodStart: PERIOD_START,
        periodEnd: new Date('2026-09-01T00:00:00.000Z'),
        lastClosedPeriodStart: PREV_PERIOD_START,
      },
    ])

    const terminal = await claimTerminalPeriod('sub-1', { sealLagging: true })

    expect(terminal.markerWasCurrent).toBe(false)
    const markerSet = dbChainMockFns.set.mock.calls.find(
      (call) => (call[0] as Record<string, unknown>).lastClosedPeriodStart instanceof Date
    )
    expect(markerSet).toBeDefined()
  })
})

describe('isSubscriptionCycleCloseCurrent', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('is pending when the marker lags the period start or was never initialized', async () => {
    queueTableRows(schemaMock.subscription, [
      { periodStart: PERIOD_START, lastClosedPeriodStart: PREV_PERIOD_START },
    ])
    await expect(isSubscriptionCycleCloseCurrent('sub-1')).resolves.toBe(false)

    queueTableRows(schemaMock.subscription, [
      { periodStart: PERIOD_START, lastClosedPeriodStart: null },
    ])
    await expect(isSubscriptionCycleCloseCurrent('sub-1')).resolves.toBe(false)
  })
})

describe('sweepBillingCycleCloses', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockIsFree.mockReturnValue(false)
    mockIsEnterprise.mockReturnValue(false)
  })

  it('iterates candidates in keyset pages, fetching until a short page', async () => {
    queueTableRows(
      schemaMock.subscription,
      Array.from({ length: 250 }, (_, i) =>
        subRow({ id: `sub-p1-${String(i).padStart(3, '0')}`, lastClosedPeriodStart: null })
      )
    )
    queueTableRows(schemaMock.subscription, [
      subRow({ id: 'sub-p2-0', lastClosedPeriodStart: null }),
      subRow({ id: 'sub-p2-1', lastClosedPeriodStart: null }),
      subRow({ id: 'sub-p2-2', lastClosedPeriodStart: null }),
    ])

    const summary = await sweepBillingCycleCloses()

    expect(summary).toEqual({ candidates: 253, closed: 0, initialized: 253, failed: 0 })
    // A full page signals another fetch; the short second page ends the loop.
    expect(dbChainMockFns.limit).toHaveBeenCalledTimes(2)
  })

  it('isolates a failing close inside a page', async () => {
    // 'sub-bad' has a lagging marker past the grace, so its close proceeds
    // into the org-scope lookup and blows up; 'sub-ok' initializes. The page
    // completes and the failure is counted, never rethrown.
    queueTableRows(schemaMock.subscription, [
      subRow({ id: 'sub-bad' }),
      subRow({ id: 'sub-ok', lastClosedPeriodStart: null }),
    ])
    mockIsSubscriptionOrgScoped.mockRejectedValueOnce(new Error('boom'))

    const summary = await sweepBillingCycleCloses()

    expect(summary).toEqual({ candidates: 2, closed: 0, initialized: 1, failed: 1 })
  })
})
