import {
  member,
  organization,
  permissions,
  subscription,
  usageLog,
  user,
  workspace,
} from '@sim/db/schema'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import { billingIdentityLockMock } from '@sim/testing/mocks/billing-identity-lock.mock'
import { billingPlanMock } from '@sim/testing/mocks/billing-plan.mock'
import { billingUsageMock } from '@sim/testing/mocks/billing-usage.mock'
import { organizationMemberLimitsMock } from '@sim/testing/mocks/organization-member-limits.mock'
import { organizationMembershipMock } from '@sim/testing/mocks/organization-membership.mock'
import { organizationSeatsMock } from '@sim/testing/mocks/organization-seats.mock'
import { outboxServiceMock, outboxServiceMockFns } from '@sim/testing/mocks/outbox-service.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.unmock('drizzle-orm')

const hoistedMocks = vi.hoisted(() => ({
  provisionings: new Map(),
  resolveMetadataIntent: vi.fn(),
  countPendingSeatInvitations: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)
/**
 * Cuts the import chain dashboard.ts -> admin-move.ts -> invitations/core ->
 * lib/auth/auth.ts. The auth module throws at import time when another suite
 * in this shared worker has clobbered NEXT_PUBLIC_APP_URL, which fails this
 * file's collection under `isolate: false`.
 */
vi.mock('@/lib/workspaces/admin-move', () => ({
  moveWorkspaceToOrganization: vi.fn(),
}))
/**
 * Keeps this suite from being the first loader of the real plan/usage modules
 * in the shared worker. Under `isolate: false` the first import freezes a
 * module's dependency bindings, which would break the dedicated plan/usage
 * suites when they run later with their own dependency mocks.
 */
vi.mock('@/lib/billing/core/plan', () => billingPlanMock)
vi.mock('@/lib/billing/core/usage', () => billingUsageMock)
vi.mock('@/lib/billing/enterprise-provisioning', () => ({
  getLatestEnterpriseProvisionings: vi.fn(async () => hoistedMocks.provisionings),
}))
vi.mock('@/lib/billing/enterprise-outbox', () => ({
  enterpriseMetadataSyncPayloadSchema: { safeParse: vi.fn() },
  resolveEnterpriseMetadataIntent: hoistedMocks.resolveMetadataIntent,
}))
vi.mock('@/lib/billing/organizations/member-limits', () => organizationMemberLimitsMock)
vi.mock('@/lib/billing/organizations/identity-lock', () => billingIdentityLockMock)
vi.mock('@/lib/billing/organizations/membership', () => organizationMembershipMock)
vi.mock('@/lib/billing/organizations/seats', () => organizationSeatsMock)
vi.mock('@/lib/billing/validation/seat-management', () => ({
  countPendingSeatInvitations: hoistedMocks.countPendingSeatInvitations,
}))
vi.mock('@/lib/core/idempotency/transaction', () => ({
  executeTransactionallyIdempotent: vi.fn(),
}))
vi.mock('@/lib/core/outbox/service', () => outboxServiceMock)

import {
  getDashboardMemberTransferPreflight,
  listDashboardOrganizations,
  listDashboardUsers,
  toDashboardConfigurationUpdate,
  updateDashboardEnterpriseReportingPeriod,
  updateDashboardEnterpriseSeats,
  updateDashboardOrganizationLimits,
} from '@/lib/admin/dashboard'

const mocks = Object.assign(hoistedMocks, {
  enqueueOutboxEvent: outboxServiceMockFns.mockEnqueueOutboxEvent,
})

describe('getDashboardMemberTransferPreflight', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('pages workspace choices and exposes an empty default selection above the exact cap', async () => {
    // The attachable-workspace filter first looks up the user's personal organization; none here.
    queueTableRows(member, [])
    queueTableRows(organization, [{ name: 'Destination', kind: 'team' }])
    queueTableRows(user, [
      {
        id: 'user-1',
        name: 'User',
        email: 'user@example.com',
        memberId: null,
        role: null,
        organizationId: null,
        organizationName: null,
      },
    ])
    queueTableRows(workspace, [{ value: 75 }])
    queueTableRows(workspace, [
      { id: 'workspace-51', name: 'Matching workspace', archivedAt: null },
    ])
    queueTableRows(workspace, [
      {
        id: 'workspace-1',
        name: 'First eligible workspace',
        archivedAt: null,
        total: 1_205,
      },
    ])

    const result = await getDashboardMemberTransferPreflight('org-destination', 'user-1', {
      search: 'matching',
      limit: 25,
      offset: 50,
    })

    expect(result.personalWorkspaces).toEqual([
      { id: 'workspace-51', name: 'Matching workspace', archived: false },
    ])
    expect(result.workspacePagination).toEqual({
      total: 75,
      limit: 25,
      offset: 50,
      hasMore: true,
    })
    expect(result.workspaceSelection).toEqual({
      totalEligible: 1_205,
      defaultSelectedIds: [],
      defaultSelectedWorkspaces: [],
      includesAllEligible: false,
      limit: 1_000,
    })
    expect(dbChainMockFns.limit).toHaveBeenCalledWith(1_001)
  })
})

describe('updateDashboardEnterpriseSeats', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('refuses to reduce capacity below members plus live pending seat reservations', async () => {
    queueTableRows(subscription, [
      { id: 'sub-1', plan: 'enterprise', status: 'active', metadata: { seats: 10 } },
    ])
    queueTableRows(member, [{ value: 5 }])
    mocks.countPendingSeatInvitations.mockResolvedValue(2)

    await expect(
      updateDashboardEnterpriseSeats('org-1', 6, {
        id: 'admin-1',
        name: 'Admin',
        email: 'admin@example.com',
      })
    ).rejects.toThrow('below 7 occupied or reserved seats')

    expect(mocks.enqueueOutboxEvent).not.toHaveBeenCalled()
  })
})

afterAll(() => {
  resetDbChainMock()
})

describe('toDashboardConfigurationUpdate', () => {
  it('converts the pending Stripe metadata intent without replacing applied values', () => {
    expect(
      toDashboardConfigurationUpdate({
        latestRevision: 2,
        desiredMetadata: {},
        desiredTerms: null,
        hasUnappliedIntent: true,
        effectiveSeatCapacity: 20,
        seatsUncapped: false,
        configurationUpdate: {
          id: 'config-2',
          status: 'pending',
          requestedMetadata: {
            usageLimitCredits: 10_000_000,
            seats: 20,
            concurrencyLimit: 50,
          },
          requestedTerms: null,
          providerAccepted: false,
          error: null,
        },
      })
    ).toEqual({
      id: 'config-2',
      status: 'pending',
      requestedUsageLimitDollars: 50_000,
      requestedReportingPeriodInterval: null,
      requestedReportingPeriodAnchorDate: null,
      requestedSeats: 20,
      requestedSelfServe: null,
      requestedSeatPriceUsd: null,
      requestedConcurrencyLimit: 50,
      requestedWorkflowExecutionTimeoutSeconds: null,
      providerAccepted: false,
      retryable: true,
      error: null,
    })
  })
})

describe('listDashboardUsers', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('reads a personal-organization owner’s usage from their own plan, not as organization spend', async () => {
    queueTableRows(user, [{ total: 1 }])
    queueTableRows(user, [
      {
        id: 'user-1',
        name: 'Owner',
        email: 'owner@example.com',
        organizationId: 'org-personal',
        organizationName: 'Owner',
        organizationKind: 'personal',
      },
    ])
    queueTableRows(subscription, [])
    queueTableRows(usageLog, [{ entityId: 'user-1', cost: '3' }])

    const result = await listDashboardUsers({ search: '', limit: 50, offset: 0 })

    expect(result.data[0]).toMatchObject({ id: 'user-1', usageDollars: 3 })
  })
})

describe('listDashboardOrganizations', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.provisionings = new Map()
  })

  it('reports ledger usage for an Enterprise subscription using its Stripe period', async () => {
    queueTableRows(organization, [{ total: 1 }])
    queueTableRows(organization, [
      { id: 'org-1', name: 'One', orgUsageLimit: '100', creditBalance: '0' },
    ])
    queueTableRows(member, [
      {
        organizationId: 'org-1',
        memberCount: 1,
        ownerId: 'owner-1',
        ownerName: 'Owner',
        ownerEmail: 'owner@example.com',
      },
    ])
    queueTableRows(permissions, [])
    queueTableRows(subscription, [
      {
        id: 'sub-1',
        referenceId: 'org-1',
        plan: 'enterprise',
        status: 'active',
        billingInterval: 'month',
        periodStart: new Date('2026-08-01T00:00:00.000Z'),
        periodEnd: new Date('2026-09-01T00:00:00.000Z'),
        metadata: { invoiceAmountCents: 10_000, seats: 1 },
      },
    ])
    queueTableRows(usageLog, [{ entityId: 'org-1', cost: '2.5' }])

    const result = await listDashboardOrganizations({ search: '', limit: 50, offset: 0 })

    expect(result.data[0]).toMatchObject({
      reportingPeriod: { source: 'stripe' },
      usage: { usedDollars: 2.5, workflowRuns: null },
    })
  })

  it('does not inject the frozen Stripe-period baseline into a custom reporting period', async () => {
    queueTableRows(organization, [{ total: 1 }])
    queueTableRows(organization, [
      { id: 'org-1', name: 'One', orgUsageLimit: '100', creditBalance: '0' },
    ])
    queueTableRows(member, [
      {
        organizationId: 'org-1',
        memberCount: 1,
        ownerId: 'owner-1',
        ownerName: 'Owner',
        ownerEmail: 'owner@example.com',
      },
    ])
    queueTableRows(permissions, [])
    queueTableRows(subscription, [
      {
        id: 'sub-1',
        referenceId: 'org-1',
        plan: 'enterprise',
        status: 'active',
        billingInterval: 'year',
        periodStart: new Date('2026-08-01T00:00:00.000Z'),
        periodEnd: new Date('2026-09-01T00:00:00.000Z'),
        metadata: {
          invoiceAmountCents: 10_000,
          seats: 1,
          reportingPeriodAnchorDate: '2026-01-01',
        },
      },
    ])
    queueTableRows(usageLog, [{ entityId: 'org-1', cost: '2.5' }])
    queueTableRows(member, [{ organizationId: 'org-1', cost: '1.5' }])

    const result = await listDashboardOrganizations({ search: '', limit: 50, offset: 0 })

    expect(result.data[0]).toMatchObject({
      reportingPeriod: { source: 'reporting', anchorDate: '2026-01-01', interval: 'year' },
      usage: { usedDollars: 2.5 },
    })
  })
})

describe('updateDashboardOrganizationLimits', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.resolveMetadataIntent.mockResolvedValue({
      latestRevision: 2,
      desiredMetadata: {
        plan: 'enterprise',
        referenceId: 'org-1',
        seats: 10,
        usageLimitCredits: 18_000,
      },
      desiredTerms: null,
      hasUnappliedIntent: false,
      effectiveSeatCapacity: 10,
      configurationUpdate: null,
    })
  })

  it('writes a configured Stripe base that materializes to the requested total after prepaid', async () => {
    queueTableRows(organization, [{ id: 'org-1', creditBalance: '10', orgUsageLimit: '100' }])
    queueTableRows(subscription, [
      {
        id: 'sub-1',
        plan: 'enterprise',
        status: 'active',
        metadata: { usageLimitCredits: 18_000, seats: 10 },
      },
    ])

    await updateDashboardOrganizationLimits(
      'org-1',
      { usageLimitDollars: 50 },
      { id: 'admin-1', name: 'Admin', email: 'admin@sim.ai' }
    )

    expect(mocks.enqueueOutboxEvent).toHaveBeenCalledWith(
      expect.anything(),
      'stripe.sync-enterprise-metadata',
      expect.objectContaining({
        subscriptionId: 'sub-1',
        metadata: expect.objectContaining({ usageLimitCredits: 8_000 }),
      })
    )
  })

  it('rejects a total limit below the prepaid balance', async () => {
    queueTableRows(organization, [{ id: 'org-1', creditBalance: '10', orgUsageLimit: '100' }])
    queueTableRows(subscription, [
      { id: 'sub-1', plan: 'enterprise', status: 'active', metadata: {} },
    ])

    await expect(
      updateDashboardOrganizationLimits(
        'org-1',
        { usageLimitDollars: 5 },
        { id: 'admin-1', name: 'Admin', email: 'admin@sim.ai' }
      )
    ).rejects.toThrow('cannot be below its prepaid balance')
    expect(mocks.enqueueOutboxEvent).not.toHaveBeenCalled()
  })

  it('refuses a personal organization as a conflict without writing a limit', async () => {
    queueTableRows(organization, [
      { id: 'org-1', kind: 'personal', creditBalance: '0', orgUsageLimit: null },
    ])

    await expect(
      updateDashboardOrganizationLimits(
        'org-1',
        { usageLimitDollars: 50 },
        { id: 'admin-1', name: 'Admin', email: 'admin@sim.ai' }
      )
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })
})

describe('updateDashboardEnterpriseReportingPeriod', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.resolveMetadataIntent.mockResolvedValue({
      latestRevision: 3,
      desiredMetadata: {
        plan: 'enterprise',
        referenceId: 'org-1',
        seats: 10,
        monthlyPrice: 125,
      },
      desiredTerms: null,
      hasUnappliedIntent: false,
      effectiveSeatCapacity: 10,
      configurationUpdate: null,
    })
  })

  it('queues only independent reporting metadata and preserves commercial metadata', async () => {
    queueTableRows(subscription, [
      {
        id: 'sub-1',
        stripeSubscriptionId: 'stripe-sub-1',
        plan: 'enterprise',
        status: 'active',
        billingInterval: 'month',
        metadata: {
          plan: 'enterprise',
          referenceId: 'org-1',
          monthlyPrice: 125,
          seats: 10,
        },
      },
    ])

    await updateDashboardEnterpriseReportingPeriod(
      'org-1',
      {
        reportingPeriodInterval: 'year',
        reportingPeriodAnchorDate: '2026-01-31',
      },
      { id: 'admin-1', name: 'Admin', email: 'admin@sim.ai' }
    )

    expect(mocks.enqueueOutboxEvent).toHaveBeenCalledWith(
      expect.anything(),
      'stripe.sync-enterprise-metadata',
      expect.objectContaining({
        revision: 4,
        metadata: expect.objectContaining({
          monthlyPrice: 125,
          reportingPeriodAnchorDate: '2026-01-31',
          reportingPeriodInterval: 'year',
        }),
      })
    )
    expect(mocks.enqueueOutboxEvent.mock.calls[0][2]).not.toHaveProperty('terms')
  })
})
