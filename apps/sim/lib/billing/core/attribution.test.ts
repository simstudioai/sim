import { dbChainMockFns, resetDbChainMock, resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { billingCoreMock, billingCoreMockFns } from '@sim/testing/mocks/billing-core.mock'
import { billingPlanMock, billingPlanMockFns } from '@sim/testing/mocks/billing-plan.mock'
import {
  billingUsageMonitorMock,
  billingUsageMonitorMockFns,
} from '@sim/testing/mocks/billing-usage-monitor.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/billing/calculations/usage-monitor', () => billingUsageMonitorMock)

vi.mock('@/lib/billing/core/billing', () => billingCoreMock)

vi.mock('@/lib/billing/core/plan', () => billingPlanMock)

import {
  assertBillingAttributionOwner,
  assertBillingAttributionSnapshot,
  billingAttributionsEqual,
  checkAccountBillingBlocks,
  checkAttributedBillingBlocks,
  checkAttributedUsageLimits,
  requireAccountBillingDecisionHeader,
  requireBillingAttributionHeader,
  requireBillingCallbackAttribution,
  requireBillingRequestIdHeader,
  requireWorkspaceBillingAttributionHeader,
  resolveBillingAttribution,
  resolveLegacyV0BillingAttribution,
  serializeBillingAttributionHeader,
  toBillingContext,
} from '@/lib/billing/core/attribution'

const {
  mockCheckBillingBlocked,
  mockCheckBillingEntityBlocked,
  mockCheckOrganizationMemberUsageLimit,
  mockCheckUsageStatus,
} = billingUsageMonitorMockFns
const { mockGetOrganizationSubscription } = billingCoreMockFns
const { mockGetHighestPriorityPersonalSubscription } = billingPlanMockFns

afterAll(() => {
  resetDbChainMock()
})

const ORG_SUBSCRIPTION = {
  id: 'sub-org-b',
  plan: 'team_25000',
  referenceId: 'org-b',
  seats: 4,
  status: 'active',
  periodStart: new Date('2026-07-01T00:00:00.000Z'),
  periodEnd: new Date('2026-08-01T00:00:00.000Z'),
}

afterAll(resetEnvFlagsMock)

describe('resolveBillingAttribution', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockCheckBillingBlocked.mockResolvedValue({ blocked: false })
    mockCheckBillingEntityBlocked.mockResolvedValue({ blocked: false })
    mockCheckUsageStatus.mockResolvedValue({
      currentUsage: 10,
      isExceeded: false,
      limit: 100,
      organizationId: 'org-b',
      percentUsed: 10,
      isWarning: false,
      scope: 'organization',
    })
    mockCheckOrganizationMemberUsageLimit.mockResolvedValue({
      currentUsage: 5,
      isExceeded: false,
      limit: null,
    })
  })

  it('bills the workspace organization while retaining an external session actor', async () => {
    dbChainMockFns.limit.mockResolvedValue([
      {
        billedAccountUserId: 'owner-b',
        organizationId: 'org-b',
      },
    ])
    mockGetOrganizationSubscription.mockResolvedValue(ORG_SUBSCRIPTION)

    const attribution = await resolveBillingAttribution({
      actorUserId: 'external-a',
      workspaceId: 'workspace-b',
    })

    expect(attribution).toEqual({
      actorUserId: 'external-a',
      billedAccountUserId: 'owner-b',
      billingEntity: { id: 'org-b', type: 'organization' },
      billingPeriod: {
        end: '2026-08-01T00:00:00.000Z',
        source: 'stripe',
        start: '2026-07-01T00:00:00.000Z',
      },
      organizationId: 'org-b',
      payerSubscription: {
        id: 'sub-org-b',
        periodEnd: '2026-08-01T00:00:00.000Z',
        periodStart: '2026-07-01T00:00:00.000Z',
        plan: 'team_25000',
        referenceId: 'org-b',
        seats: 4,
        status: 'active',
      },
      workspaceId: 'workspace-b',
    })
    expect(mockGetHighestPriorityPersonalSubscription).not.toHaveBeenCalled()
    expect(Object.isFrozen(attribution)).toBe(true)
    expect(Object.isFrozen(attribution.billingEntity)).toBe(true)
  })

  it('fails closed when the payer subscription lookup fails', async () => {
    dbChainMockFns.limit.mockResolvedValue([
      {
        billedAccountUserId: 'owner-b',
        organizationId: 'org-b',
      },
    ])
    mockGetOrganizationSubscription.mockImplementationOnce(
      async (_organizationId: string, options?: { onError?: 'return-null' | 'throw' }) => {
        if (options?.onError === 'throw') throw new Error('subscription lookup failed')
        return null
      }
    )

    await expect(
      resolveBillingAttribution({
        actorUserId: 'actor-a',
        workspaceId: 'workspace-b',
      })
    ).rejects.toThrow('subscription lookup failed')
  })

  it('rejects a subscription that does not belong to the exact workspace payer', async () => {
    dbChainMockFns.limit.mockResolvedValue([
      {
        billedAccountUserId: 'owner-b',
        organizationId: 'org-b',
      },
    ])
    mockGetOrganizationSubscription.mockResolvedValue({
      ...ORG_SUBSCRIPTION,
      referenceId: 'org-a',
    })

    await expect(
      resolveBillingAttribution({
        actorUserId: 'actor-a',
        workspaceId: 'workspace-b',
      })
    ).rejects.toThrow('does not belong to workspace payer org-b')
  })

  it('fails closed when the workspace payer cannot be resolved', async () => {
    dbChainMockFns.limit.mockResolvedValue([])

    await expect(
      resolveBillingAttribution({
        actorUserId: 'actor-a',
        workspaceId: 'missing-workspace',
      })
    ).rejects.toThrow('Unable to resolve billing payer for workspace missing-workspace')
  })

  it('resolves markerless legacy-v0 from the current workspace payer', async () => {
    dbChainMockFns.limit.mockResolvedValue([
      {
        billedAccountUserId: 'owner-b',
        organizationId: 'org-b',
      },
    ])
    mockGetOrganizationSubscription.mockResolvedValue(ORG_SUBSCRIPTION)

    await expect(
      resolveLegacyV0BillingAttribution({
        actorUserId: 'actor-a',
        workspaceId: 'workspace-b',
      })
    ).resolves.toMatchObject({
      actorUserId: 'actor-a',
      workspaceId: 'workspace-b',
      billedAccountUserId: 'owner-b',
      billingEntity: { type: 'organization', id: 'org-b' },
    })
  })

  it('converts the serialized period back to the exact runtime billing context', async () => {
    dbChainMockFns.limit.mockResolvedValue([
      {
        billedAccountUserId: 'owner-b',
        organizationId: 'org-b',
      },
    ])
    mockGetOrganizationSubscription.mockResolvedValue(ORG_SUBSCRIPTION)
    const attribution = await resolveBillingAttribution({
      actorUserId: 'actor-a',
      workspaceId: 'workspace-b',
    })

    expect(toBillingContext(attribution)).toEqual({
      billingEntity: { type: 'organization', id: 'org-b' },
      billingPeriod: {
        end: new Date('2026-08-01T00:00:00.000Z'),
        source: 'stripe',
        start: new Date('2026-07-01T00:00:00.000Z'),
      },
    })
  })
})

describe('account billing decision header', () => {
  const decision = {
    userId: 'actor',
    billingEntity: { type: 'user', id: 'actor' },
    billingPeriod: {
      start: '2026-07-01T00:00:00.000Z',
      end: '2026-08-01T00:00:00.000Z',
      source: 'stripe',
    },
  }
  const header = (value: unknown) =>
    new Headers({ 'x-sim-billing-account-decision': encodeURIComponent(JSON.stringify(value)) })

  it('restores the admitted payer subscription', () => {
    expect(
      requireAccountBillingDecisionHeader(header({ ...decision, payerSubscriptionId: 'sub-1' }))
    ).toMatchObject({ payerSubscriptionId: 'sub-1' })
    expect(requireAccountBillingDecisionHeader(header(decision))).not.toHaveProperty(
      'payerSubscriptionId'
    )
  })

  it.each([42, '', ' ', null, { id: 'sub-1' }])(
    'refuses a payer subscription of %j',
    (payerSubscriptionId) => {
      expect(() =>
        requireAccountBillingDecisionHeader(header({ ...decision, payerSubscriptionId }))
      ).toThrow('Account billing decision header is malformed')
    }
  )
})

describe('serialized attribution boundaries', () => {
  const attribution = {
    actorUserId: 'actor-a',
    billedAccountUserId: 'owner-b',
    billingEntity: { type: 'organization' as const, id: 'org-b' },
    billingPeriod: {
      start: '2026-07-01T00:00:00.000Z',
      end: '2026-08-01T00:00:00.000Z',
      source: 'stripe',
    },
    organizationId: 'org-b',
    payerSubscription: {
      id: 'sub-org-b',
      periodEnd: '2026-08-01T00:00:00.000Z',
      periodStart: '2026-07-01T00:00:00.000Z',
      plan: 'team_25000',
      referenceId: 'org-b',
      seats: 4,
      status: 'active',
    },
    workspaceId: 'workspace-b',
  }

  it('settles the immutable organization owner without inventing a workspace on ledger replay', () => {
    const snapshot = { ...attribution, workspaceId: null }
    const headers = new Headers({
      'x-sim-billing-attribution': serializeBillingAttributionHeader(snapshot),
    })
    expect(
      requireBillingAttributionHeader(headers, { actorUserId: 'actor-a', organizationId: 'org-b' })
    ).toEqual(snapshot)
    expect(requireBillingCallbackAttribution(headers, { actorUserId: 'actor-a' })).toEqual(snapshot)
    expect(() => requireBillingCallbackAttribution(headers, { actorUserId: 'other' })).toThrow()
    expect(() =>
      requireBillingCallbackAttribution(headers, {
        actorUserId: 'actor-a',
        workspaceId: 'workspace-b',
      })
    ).toThrow()
    expect(() =>
      requireBillingCallbackAttribution(headers, {
        actorUserId: 'actor-a',
        organizationId: 'org-other',
      })
    ).toThrow()
    const workspaceHeaders = new Headers({
      'x-sim-billing-attribution': serializeBillingAttributionHeader(attribution),
    })
    expect(() =>
      requireBillingCallbackAttribution(workspaceHeaders, { actorUserId: 'actor-a' })
    ).toThrow()
  })

  it('round-trips and freezes a trusted internal-request snapshot', () => {
    const headers = new Headers({
      'x-sim-billing-attribution': serializeBillingAttributionHeader(attribution),
    })

    const restored = requireBillingAttributionHeader(headers, {
      actorUserId: 'actor-a',
      workspaceId: 'workspace-b',
    })

    expect(restored).toEqual(attribution)
    expect(Object.isFrozen(restored)).toBe(true)
    expect(Object.isFrozen(restored.payerSubscription)).toBe(true)
  })

  it('fails closed when a required internal snapshot is missing', () => {
    expect(() =>
      requireBillingAttributionHeader(new Headers(), {
        actorUserId: 'actor-a',
        workspaceId: 'workspace-b',
      })
    ).toThrow('Billing attribution header is required')
  })

  it('restores an executor snapshot by canonical workspace without making its actor authority', () => {
    const headers = new Headers({
      'x-sim-billing-attribution': serializeBillingAttributionHeader(attribution),
    })

    expect(
      requireWorkspaceBillingAttributionHeader(headers, { workspaceId: 'workspace-b' })
    ).toEqual(attribution)
    expect(() =>
      requireWorkspaceBillingAttributionHeader(headers, { workspaceId: 'workspace-other' })
    ).toThrow('does not match the authenticated request scope')
  })

  it('rejects inconsistent or cross-scope serialized snapshots', () => {
    expect(() =>
      assertBillingAttributionSnapshot({
        ...attribution,
        billingEntity: { type: 'organization', id: 'org-a' },
      })
    ).toThrow('payer fields are inconsistent')

    const headers = new Headers({
      'x-sim-billing-attribution': serializeBillingAttributionHeader(attribution),
    })
    expect(() =>
      requireBillingAttributionHeader(headers, {
        actorUserId: 'other-actor',
        workspaceId: 'workspace-b',
      })
    ).toThrow('does not match the authenticated request scope')
  })

  it('requires a canonical server billing request UUID', () => {
    expect(
      requireBillingRequestIdHeader(
        new Headers({
          'x-sim-billing-request-id': '0190c03f-9f7d-4b79-8b58-e7f779fd29e1',
        })
      )
    ).toBe('0190c03f-9f7d-4b79-8b58-e7f779fd29e1')
    expect(() =>
      requireBillingRequestIdHeader(
        new Headers({ 'x-sim-billing-request-id': 'caller-controlled' })
      )
    ).toThrow('valid billing request ID')
  })

  it('compares independently decoded snapshots canonically', () => {
    expect(
      billingAttributionsEqual(attribution, {
        ...attribution,
        billingPeriod: {
          start: '2026-06-30T20:00:00.000-04:00',
          end: '2026-07-31T20:00:00.000-04:00',
          source: 'stripe',
        },
      })
    ).toBe(true)
  })
})

describe('checkAccountBillingBlocks', () => {
  const decision = {
    userId: 'actor',
    billingEntity: { type: 'organization' as const, id: 'original-payer' },
    billingPeriod: { start: '2026-07-01T00:00:00.000Z', end: '2026-08-01T00:00:00.000Z' },
  }

  beforeEach(() => {
    mockCheckBillingBlocked.mockReset().mockResolvedValue({ blocked: false })
    mockCheckBillingEntityBlocked.mockReset().mockResolvedValue({ blocked: false })
  })

  it('refuses the exact actor and original payer when either is blocked', async () => {
    mockCheckBillingBlocked.mockImplementation(async (userId: string) => ({
      blocked: userId === 'actor',
    }))
    await expect(checkAccountBillingBlocks(decision)).resolves.toMatchObject({
      blocked: true,
      scope: 'actor',
    })

    mockCheckBillingBlocked.mockResolvedValue({ blocked: false })
    mockCheckBillingEntityBlocked.mockImplementation(async (entity: { id: string }) => ({
      blocked: entity.id === 'original-payer',
    }))
    await expect(checkAccountBillingBlocks(decision)).resolves.toMatchObject({
      blocked: true,
      scope: 'payer',
    })
  })

  it('reports an actor block ahead of a payer block', async () => {
    mockCheckBillingBlocked.mockResolvedValue({ blocked: true, message: 'Actor frozen.' })
    mockCheckBillingEntityBlocked.mockResolvedValue({ blocked: true, message: 'Payer frozen.' })
    await expect(checkAccountBillingBlocks(decision)).resolves.toEqual({
      blocked: true,
      message: 'Actor frozen.',
      scope: 'actor',
    })
  })

  it('answers a personal payer from the actor standing alone', async () => {
    mockCheckBillingEntityBlocked.mockResolvedValue({ blocked: true })
    await expect(
      checkAccountBillingBlocks({ ...decision, billingEntity: { type: 'user', id: 'actor' } })
    ).resolves.toMatchObject({ blocked: false })
  })
})

describe('checkAttributedUsageLimits', () => {
  beforeEach(() => {
    resetDbChainMock()
    setEnvFlags({ isBillingEnabled: true })
    setEnvFlags({ isHosted: true })
    mockCheckBillingBlocked.mockResolvedValue({ blocked: false })
    mockCheckBillingEntityBlocked.mockResolvedValue({ blocked: false })
    mockCheckUsageStatus.mockResolvedValue({
      currentUsage: 40,
      isExceeded: false,
      limit: 100,
      organizationId: 'org-b',
      percentUsed: 40,
      isWarning: false,
      scope: 'organization',
    })
    mockCheckOrganizationMemberUsageLimit.mockResolvedValue({
      currentUsage: 5,
      isExceeded: false,
      limit: 25,
    })
  })

  const attribution = {
    actorUserId: 'external-a',
    billedAccountUserId: 'owner-b',
    billingEntity: { type: 'organization' as const, id: 'org-b' },
    billingPeriod: {
      start: '2026-07-01T00:00:00.000Z',
      end: '2026-08-01T00:00:00.000Z',
    },
    organizationId: 'org-b',
    payerSubscription: {
      id: 'sub-org-b',
      periodEnd: '2026-08-01T00:00:00.000Z',
      periodStart: '2026-07-01T00:00:00.000Z',
      plan: 'team_25000',
      referenceId: 'org-b',
      seats: 4,
      status: 'active',
    },
    workspaceId: 'workspace-b',
  }

  it('checks a BYOK-style block gate against the actor and exact workspace payer', async () => {
    mockCheckBillingEntityBlocked.mockResolvedValue({
      blocked: true,
      message: 'Workspace payer frozen.',
    })

    await expect(checkAttributedBillingBlocks(attribution)).resolves.toEqual({
      blocked: true,
      message: 'Workspace payer frozen.',
      scope: 'payer',
    })

    expect(mockCheckBillingBlocked).toHaveBeenCalledWith('external-a')
    expect(mockCheckBillingEntityBlocked).toHaveBeenCalledWith({
      id: 'org-b',
      type: 'organization',
    })
    expect(mockCheckUsageStatus).not.toHaveBeenCalled()
  })

  it('checks the actor account before the payer pool', async () => {
    mockCheckBillingBlocked.mockResolvedValue({
      blocked: true,
      message: 'Actor account frozen.',
    })

    await expect(checkAttributedUsageLimits(attribution)).resolves.toMatchObject({
      isExceeded: true,
      message: 'Actor account frozen.',
      scope: 'actor',
    })
    expect(mockCheckUsageStatus).not.toHaveBeenCalled()
    expect(mockCheckBillingEntityBlocked).not.toHaveBeenCalled()
    expect(mockCheckOrganizationMemberUsageLimit).not.toHaveBeenCalled()
  })

  it('blocks the exact workspace payer before payer usage or member-cap checks', async () => {
    mockCheckBillingEntityBlocked.mockResolvedValue({
      blocked: true,
      message: 'Organization billing issue.',
    })

    await expect(checkAttributedUsageLimits(attribution)).resolves.toMatchObject({
      isExceeded: true,
      message: 'Organization billing issue.',
      scope: 'payer',
    })
    expect(mockCheckBillingEntityBlocked).toHaveBeenCalledWith({
      id: 'org-b',
      type: 'organization',
    })
    expect(mockCheckUsageStatus).not.toHaveBeenCalled()
    expect(mockCheckOrganizationMemberUsageLimit).not.toHaveBeenCalled()
  })

  it('names a billing block and an unreadable ledger apart from a spent limit', async () => {
    mockCheckBillingBlocked.mockResolvedValueOnce({ blocked: true, message: 'Frozen.' })
    await expect(checkAttributedUsageLimits(attribution)).resolves.toMatchObject({
      isExceeded: true,
      reason: 'billing_blocked',
    })

    mockCheckUsageStatus.mockResolvedValueOnce({
      currentUsage: 0,
      isExceeded: true,
      limit: 0,
      organizationId: null,
      percentUsed: 100,
      isWarning: false,
      scope: 'user',
      unavailable: true,
    })
    const unavailable = await checkAttributedUsageLimits(attribution)
    expect(unavailable).toMatchObject({ isExceeded: true, reason: 'usage_unavailable' })
    expect(unavailable.message ?? '').not.toMatch(/\$/)
  })

  it('returns payer exhaustion before checking the actor member cap', async () => {
    mockCheckUsageStatus.mockResolvedValue({
      currentUsage: 100,
      isExceeded: true,
      limit: 100,
      organizationId: 'org-b',
      percentUsed: 100,
      isWarning: false,
      scope: 'organization',
    })

    await expect(checkAttributedUsageLimits(attribution)).resolves.toMatchObject({
      isExceeded: true,
      payerUsage: { currentUsage: 100, limit: 100 },
      scope: 'payer',
    })
    expect(mockCheckUsageStatus).toHaveBeenCalledWith(
      'owner-b',
      expect.objectContaining({ referenceId: 'org-b' })
    )
    expect(mockCheckOrganizationMemberUsageLimit).not.toHaveBeenCalled()
  })

  it('checks the organization-and-actor cap after the payer pool passes', async () => {
    mockCheckOrganizationMemberUsageLimit.mockResolvedValue({
      currentUsage: 25,
      isExceeded: true,
      limit: 25,
      message: 'Member cap exhausted.',
    })

    await expect(checkAttributedUsageLimits(attribution)).resolves.toMatchObject({
      isExceeded: true,
      message: 'Member cap exhausted.',
      payerUsage: { currentUsage: 40, limit: 100 },
      scope: 'member',
    })
    expect(mockCheckOrganizationMemberUsageLimit).toHaveBeenCalledWith('external-a', 'org-b', {
      end: new Date('2026-08-01T00:00:00.000Z'),
      start: new Date('2026-07-01T00:00:00.000Z'),
    })
  })
})

describe('Search billing ownership', () => {
  const attribution = {
    actorUserId: 'reader',
    workspaceId: null,
    organizationId: 'org',
    billedAccountUserId: 'owner',
    billingEntity: { type: 'organization' as const, id: 'org' },
    billingPeriod: { start: '2026-09-01T00:00:00.000Z', end: '2026-10-01T00:00:00.000Z' },
    payerSubscription: null,
  }
  it('rejects another organization and a workspace using the same ID', () => {
    expect(() => assertBillingAttributionOwner(attribution, { organizationId: 'other' })).toThrow()
    expect(() => assertBillingAttributionOwner(attribution, { workspaceId: 'org' })).toThrow()
  })
  it('does not turn a workspace billing organization into a resource grant', () => {
    const workspaceAttribution = { ...attribution, workspaceId: 'workspace' }
    expect(() =>
      assertBillingAttributionOwner(workspaceAttribution, { workspaceId: 'workspace' })
    ).not.toThrow()
    expect(() =>
      assertBillingAttributionOwner(workspaceAttribution, { organizationId: 'org' })
    ).toThrow()
  })
})

describe('sponsored attribution wire identity', () => {
  const snapshot = {
    actorUserId: 'actor',
    workspaceId: 'workspace',
    billedAccountUserId: 'owner',
    organizationId: 'org',
    billingEntity: { type: 'organization', id: 'org' },
    billingPeriod: {
      start: '2026-01-31T12:34:56.789Z',
      end: '2026-02-28T12:34:56.789Z',
      source: 'sponsorship',
    },
    payerSubscription: null,
    sponsorship: { id: 'sponsor', tier: 'team_6000', seats: 3, anchor: '2026-01-31T12:34:56.789Z' },
  }
  it('preserves sponsored period and allowance terms without inventing a paid subscription', () => {
    const validated = assertBillingAttributionSnapshot(snapshot)
    expect(JSON.parse(decodeURIComponent(serializeBillingAttributionHeader(validated)))).toEqual(
      snapshot
    )
    expect(toBillingContext(validated).billingPeriod).toMatchObject({
      source: 'sponsorship',
      start: new Date(snapshot.billingPeriod.start),
      end: new Date(snapshot.billingPeriod.end),
    })
  })
  it('refuses missing terms, personal scope and mixed subscription authority', () => {
    expect(() =>
      assertBillingAttributionSnapshot({ ...snapshot, sponsorship: undefined })
    ).toThrow()
    expect(() =>
      assertBillingAttributionSnapshot({
        ...snapshot,
        organizationId: null,
        billingEntity: { type: 'user', id: 'owner' },
      })
    ).toThrow()
    expect(() =>
      assertBillingAttributionSnapshot({
        ...snapshot,
        payerSubscription: {
          ...ORG_SUBSCRIPTION,
          referenceId: 'org',
          periodStart: snapshot.billingPeriod.start,
          periodEnd: snapshot.billingPeriod.end,
        },
      })
    ).toThrow()
  })
})
