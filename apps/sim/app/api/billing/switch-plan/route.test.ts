import { authMockFns, createMockRequest, resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { billingAccessMock, billingAccessMockFns } from '@sim/testing/mocks/billing-access.mock'
import { billingCoreMock, billingCoreMockFns } from '@sim/testing/mocks/billing-core.mock'
import { billingOrganizationMock } from '@sim/testing/mocks/billing-organization.mock'
import { billingPlanMock, billingPlanMockFns } from '@sim/testing/mocks/billing-plan.mock'
import { billingSubscriptionMock } from '@sim/testing/mocks/billing-subscription.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { stripeClientMock } from '@sim/testing/mocks/stripe.mock'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockCanManageWorkspaceBilling,
  mockGetWorkspaceHostContextForViewer,
  mockClaimCheckoutAdmission,
  mockReleaseCheckoutAdmission,
  mockReadSwitchBasis,
  mockRecordPlanSwitch,
} = vi.hoisted(() => ({
  mockCanManageWorkspaceBilling: vi.fn(),
  mockGetWorkspaceHostContextForViewer: vi.fn(),
  mockClaimCheckoutAdmission: vi.fn(),
  mockReleaseCheckoutAdmission: vi.fn(),
  mockReadSwitchBasis: vi.fn(),
  mockRecordPlanSwitch: vi.fn(),
}))

vi.mock('@/lib/billing/core/access', () => billingAccessMock)

vi.mock('@/lib/billing/core/billing', () => billingCoreMock)

vi.mock('@/lib/billing/core/organization', () => billingOrganizationMock)

vi.mock('@/lib/billing/core/plan', () => billingPlanMock)

vi.mock('@/lib/billing/core/subscription', () => billingSubscriptionMock)

vi.mock('@/lib/billing/stripe-client', () => stripeClientMock)

vi.mock('@/lib/billing/checkout-admission', () => ({
  claimCheckoutAdmission: mockClaimCheckoutAdmission,
  releaseCheckoutAdmission: mockReleaseCheckoutAdmission,
}))

vi.mock('@/lib/billing/plans', () => ({
  getPlanByName: (name: string) => ({
    name,
    priceId: 'price-month',
    annualDiscountPriceId: 'price-year',
  }),
}))

vi.mock('@/lib/billing/core/plan-switch', () => ({
  readSwitchBasis: mockReadSwitchBasis,
  recordPlanSwitch: mockRecordPlanSwitch,
}))

vi.mock('@/lib/billing/workspace-permissions', () => ({
  canManageWorkspaceBilling: mockCanManageWorkspaceBilling,
}))

vi.mock('@/lib/posthog/server', () => posthogServerMock)

vi.mock('@/lib/workspaces/host-context', () => ({
  getWorkspaceHostContextForViewer: mockGetWorkspaceHostContextForViewer,
}))

import { POST } from '@/app/api/billing/switch-plan/route'

const { mockGetOrganizationSubscription, mockIsSubscriptionOrgScoped } = billingCoreMockFns

const routeContext = { params: Promise.resolve({}) }

const { mockGetEffectiveBillingStatus } = billingAccessMockFns

const mockGetSession = authMockFns.mockGetSession

beforeAll(() => {
  setEnvFlags({ isBillingEnabled: true })
})

afterAll(resetEnvFlagsMock)

describe('POST /api/billing/switch-plan', () => {
  beforeEach(() => {
    mockGetSession.mockResolvedValue({ user: { id: 'viewer-1' } })
    mockCanManageWorkspaceBilling.mockReturnValue(true)
    mockGetOrganizationSubscription.mockResolvedValue({
      id: 'subscription-1',
      referenceId: 'organization-1',
      plan: 'enterprise',
      status: 'active',
      stripeSubscriptionId: 'stripe-subscription-1',
    })
    mockGetWorkspaceHostContextForViewer.mockResolvedValue({
      workspace: {
        id: 'workspace-1',
        name: 'Workspace',
        workspaceMode: 'organization',
        billedAccountUserId: 'payer-1',
      },
      hostOrganizationId: 'organization-1',
      ownerBilling: {
        plan: 'enterprise',
        status: 'active',
        isPaid: true,
        isPro: false,
        isTeam: false,
        isEnterprise: true,
        isOrgScoped: true,
        organizationId: 'organization-1',
        billingInterval: 'month',
        billingBlocked: false,
        billingBlockedReason: null,
      },
      viewer: {
        permission: 'admin',
        isHostOrganizationMember: true,
        isHostOrganizationAdmin: true,
      },
    })
    mockGetEffectiveBillingStatus.mockResolvedValue({
      billingBlocked: true,
      billingBlockedReason: 'payment_failed',
      blockedByOrgOwner: true,
    })
  })

  it('uses only the routed workspace payer block state', async () => {
    const response = await POST(
      createMockRequest('POST', {
        targetPlanName: 'enterprise',
        workspaceId: 'workspace-1',
      }),
      routeContext
    )

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: 'Enterprise plan changes must be handled via support',
    })
    expect(mockGetEffectiveBillingStatus).not.toHaveBeenCalled()
  })

  it('refuses to move a sponsored Team to another tier or interval', async () => {
    mockGetOrganizationSubscription.mockResolvedValueOnce({
      id: 'subscription-1',
      referenceId: 'organization-1',
      plan: 'team_6000',
      status: 'active',
      stripeSubscriptionId: 'stripe-subscription-1',
      metadata: { sponsored: true },
    })
    mockGetWorkspaceHostContextForViewer.mockResolvedValueOnce({
      workspace: {
        id: 'workspace-1',
        name: 'Workspace',
        workspaceMode: 'organization',
        billedAccountUserId: 'payer-1',
      },
      hostOrganizationId: 'organization-1',
      ownerBilling: { billingBlocked: false, billingBlockedReason: null },
      viewer: {
        permission: 'admin',
        isHostOrganizationMember: true,
        isHostOrganizationAdmin: true,
      },
    })

    const response = await POST(
      createMockRequest('POST', {
        targetPlanName: 'team_25000',
        interval: 'year',
        workspaceId: 'workspace-1',
      }),
      routeContext
    )

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: 'Sponsored plan changes must be handled via support',
    })
    expect(mockRecordPlanSwitch).not.toHaveBeenCalled()
  })

  describe('during a Pro free trial', () => {
    const personalPro = (status: string) => ({
      id: 'subscription-1',
      referenceId: 'viewer-1',
      plan: 'pro_6000',
      status,
      stripeSubscriptionId: 'stripe-subscription-1',
    })
    const mockStripeUpdate = vi.fn()

    beforeEach(() => {
      mockGetEffectiveBillingStatus.mockResolvedValue({
        billingBlocked: false,
        billingBlockedReason: null,
        blockedByOrgOwner: false,
      })
      mockIsSubscriptionOrgScoped.mockResolvedValue(false)
      mockClaimCheckoutAdmission.mockResolvedValue({ claimToken: 'claim-1' })
      stripeClientMock.requireStripeClient.mockReturnValue({
        subscriptions: {
          retrieve: vi.fn().mockResolvedValue({
            status: 'trialing',
            items: {
              data: [{ id: 'item-1', price: { id: 'price-1', recurring: { interval: 'month' } } }],
            },
          }),
          update: mockStripeUpdate,
        },
      })
    })

    it.each([
      { label: 'a tier change', targetPlanName: 'pro_25000', interval: undefined },
      { label: 'an interval change', targetPlanName: 'pro_6000', interval: 'year' },
    ])('refuses $label before touching Stripe', async (switchCase) => {
      billingPlanMockFns.mockGetHighestPrioritySubscription.mockResolvedValue(
        personalPro('trialing')
      )

      const response = await POST(
        createMockRequest('POST', {
          targetPlanName: switchCase.targetPlanName,
          interval: switchCase.interval,
        }),
        routeContext
      )

      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toMatchObject({
        error: expect.stringContaining('free trial ends'),
      })
      expect(stripeClientMock.requireStripeClient).not.toHaveBeenCalled()
    })

    it('refuses a switch Stripe still holds in trial while the row has moved on', async () => {
      const subscription = personalPro('active')
      billingPlanMockFns.mockGetHighestPrioritySubscription.mockResolvedValue(subscription)
      mockReadSwitchBasis.mockResolvedValue({ subscription, pool: undefined })

      const response = await POST(
        createMockRequest('POST', { targetPlanName: 'pro_6000', interval: 'year' }),
        routeContext
      )

      expect(response.status).toBe(409)
      expect(mockStripeUpdate).not.toHaveBeenCalled()
      expect(mockRecordPlanSwitch).not.toHaveBeenCalled()
      expect(mockReleaseCheckoutAdmission).toHaveBeenCalledWith({ claimToken: 'claim-1' })
    })
  })
})
