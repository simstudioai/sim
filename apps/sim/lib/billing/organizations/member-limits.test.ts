import { usageLog } from '@sim/db/schema'
import { billingCoreMock, billingCoreMockFns } from '@sim/testing/mocks/billing-core.mock'
import {
  dbChainMockFns,
  drizzleOrmMock,
  queueTableRows,
  resetDbChainMock,
} from '@sim/testing/mocks/database.mock'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { USAGE_LEDGER_STATEMENT_TIMEOUT_MS } from '@/lib/billing/constants'

vi.mock('@/lib/billing/core/billing', () => billingCoreMock)

import { defaultBillingPeriod } from '@/lib/billing/core/billing-period'
import {
  getOrgMemberUsageForBillingPeriod,
  getOrgMemberUsageForCurrentPeriod,
} from '@/lib/billing/organizations/member-limits'

const mockGetOrganizationSubscription = billingCoreMockFns.mockGetOrganizationSubscription
const { eq: mockEq } = drizzleOrmMock

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  resetDbChainMock()
})

afterEach(() => {
  vi.useRealTimers()
})

afterAll(() => {
  resetDbChainMock()
})

describe('getOrgMemberUsageForBillingPeriod', () => {
  it('sums the member inside the bounded ledger transaction without reading the subscription', async () => {
    const billingPeriod = {
      start: new Date('2026-06-01T00:00:00.000Z'),
      end: new Date('2026-07-01T00:00:00.000Z'),
    }
    vi.spyOn(Date, 'now').mockReturnValue(billingPeriod.start.getTime())
    queueTableRows(usageLog, [{ cost: '4.5' }])
    mockGetOrganizationSubscription.mockResolvedValue({
      periodStart: new Date('2026-07-01T00:00:00.000Z'),
      periodEnd: new Date('2026-08-01T00:00:00.000Z'),
    })

    await expect(
      getOrgMemberUsageForBillingPeriod('snapshot-org', 'actor-2', billingPeriod)
    ).resolves.toBe(4.5)

    /** The member sum is a ledger aggregate: it runs inside the bounded ledger transaction. */
    expect(dbChainMockFns.transaction).toHaveBeenCalledTimes(1)
    expect(
      dbChainMockFns.execute.mock.calls.some(([statement]) =>
        String((statement as { toSQL?: () => { sql: string } }).toSQL?.().sql).includes(
          `SET LOCAL statement_timeout = '${USAGE_LEDGER_STATEMENT_TIMEOUT_MS}ms'`
        )
      )
    ).toBe(true)

    expect(mockGetOrganizationSubscription).not.toHaveBeenCalled()
  })
})

describe('getOrgMemberUsageForCurrentPeriod', () => {
  it('reads the enforcement usage definition over the org subscription window', async () => {
    const periodStart = new Date('2026-06-01T00:00:00.000Z')
    const periodEnd = new Date('2026-07-01T00:00:00.000Z')
    mockGetOrganizationSubscription.mockResolvedValue({ periodStart, periodEnd })
    queueTableRows(usageLog, [{ cost: '5' }])

    const result = await getOrgMemberUsageForCurrentPeriod('org-1', 'user-2')

    expect(result).toBe(5)
    expect(mockGetOrganizationSubscription).toHaveBeenCalledWith('org-1')
    expect(mockEq).toHaveBeenCalledWith('usageLog.billingEntityId', 'org-1')
    expect(mockEq).toHaveBeenCalledWith('usageLog.billingPeriodStart', periodStart)
    expect(mockEq).toHaveBeenCalledWith('usageLog.billingPeriodEnd', periodEnd)
  })

  it('falls back to the all-time window when the org has no subscription period', async () => {
    queueTableRows(usageLog, [{ cost: '7' }])

    const result = await getOrgMemberUsageForCurrentPeriod('org-1', 'user-2', null)

    expect(result).toBe(7)
    expect(mockGetOrganizationSubscription).not.toHaveBeenCalled()
    expect(mockEq).toHaveBeenCalledWith('usageLog.billingPeriodStart', defaultBillingPeriod().start)
    expect(mockEq).toHaveBeenCalledWith('usageLog.billingPeriodEnd', defaultBillingPeriod().end)
  })
})
