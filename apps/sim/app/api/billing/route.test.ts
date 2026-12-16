import { authMockFns, createMockRequest, dbChainMock } from '@sim/testing'
import { billingCoreMock, billingCoreMockFns } from '@sim/testing/mocks/billing-core.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockIsProTrialEligible, mockHasPrepaidTrialRefusal } = vi.hoisted(() => ({
  mockHasPrepaidTrialRefusal: vi.fn(),
  mockIsProTrialEligible: vi.fn(),
}))

vi.mock('@/lib/billing/trial', () => ({
  hasPrepaidTrialRefusal: mockHasPrepaidTrialRefusal,
  isProTrialEligible: mockIsProTrialEligible,
}))

vi.mock('@/lib/billing/core/billing', () => billingCoreMock)

import { GET } from '@/app/api/billing/route'

const mockGetSession = authMockFns.mockGetSession
const mockGetPersonalBillingSummary = billingCoreMockFns.mockGetPersonalBillingSummary

const PERSONAL_SUMMARY = {
  type: 'individual',
  plan: 'pro_6000',
  currentUsage: 8,
  usageLimit: 30,
  percentUsed: 26.67,
  isWarning: false,
  isExceeded: false,
  daysRemaining: 12,
  creditBalance: 4,
  billingInterval: 'month',
  isPaid: true,
  isPro: true,
  isTeam: false,
  isEnterprise: false,
  isOrgScoped: false,
  organizationId: null,
  status: 'active',
  seats: null,
  metadata: null,
  stripeSubscriptionId: 'sub_personal',
  periodEnd: new Date('2026-08-01T00:00:00.000Z'),
  cancelAtPeriodEnd: false,
  billingBlocked: false,
  billingBlockedReason: null,
  blockedByOrgOwner: false,
  usage: {
    current: 8,
    limit: 30,
    percentUsed: 26.67,
    isWarning: false,
    isExceeded: false,
    billingPeriodStart: new Date('2026-07-01T00:00:00.000Z'),
    billingPeriodEnd: new Date('2026-08-01T00:00:00.000Z'),
    lastPeriodCost: 5,
    lastPeriodCopilotCost: 1,
    daysRemaining: 12,
    copilotCost: 2,
  },
} as const

function request(query: string) {
  return createMockRequest('GET', undefined, {}, `http://localhost:3000/api/billing?${query}`)
}

describe('GET /api/billing', () => {
  beforeEach(() => {
    mockGetSession.mockResolvedValue({ user: { id: 'viewer-a' } })
    mockGetPersonalBillingSummary.mockResolvedValue(PERSONAL_SUMMARY)
    mockIsProTrialEligible.mockResolvedValue(false)
    mockHasPrepaidTrialRefusal.mockResolvedValue(false)
  })

  it('keeps account billing personal even when an organization is named', async () => {
    const response = await GET(request('context=organization&id=org-a'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(mockGetPersonalBillingSummary).toHaveBeenCalledWith('viewer-a', dbChainMock.db)
    expect(body.data).toMatchObject({
      plan: 'pro_6000',
      type: 'individual',
      creditBalance: 4,
      billingBlocked: false,
      blockedByOrgOwner: false,
    })
  })
})
