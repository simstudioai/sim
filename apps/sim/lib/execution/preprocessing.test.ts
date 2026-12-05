import { loggingSessionMock, workflowAuthzMockFns } from '@sim/testing'
import { authBanMock, authBanMockFns } from '@sim/testing/mocks/auth-ban.mock'
import {
  billingAttributionMock,
  billingAttributionMockFns,
} from '@sim/testing/mocks/billing-attribution.mock'
import { billingSubscriptionMock } from '@sim/testing/mocks/billing-subscription.mock'
import {
  billingUsageGateCacheMock,
  billingUsageGateCacheMockFns,
} from '@sim/testing/mocks/billing-usage-gate-cache.mock'
import { billingUsageMonitorMock } from '@sim/testing/mocks/billing-usage-monitor.mock'
import {
  billingUsageReservationMock,
  billingUsageReservationMockFns,
} from '@sim/testing/mocks/billing-usage-reservation.mock'
import { executionLimitsMock } from '@sim/testing/mocks/execution-limits.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { loggingSessionMockFns } from '@sim/testing/mocks/logging-session.mock'
import { createMockRedis } from '@sim/testing/mocks/redis.mock'
import { redisConfigMockFns, resetRedisConfigMock } from '@sim/testing/mocks/redis-config.mock'
import { utilsHelpersMock } from '@sim/testing/mocks/utils-helpers.mock'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { coalesceLocally } from '@/lib/concurrency/singleflight'
import { ADMISSION_REJECTION_CODE } from '@/lib/core/admission/rejection'
import { ADMISSION_ERROR_CODE } from '@/lib/core/admission/transient-failure'
import { DatabaseReadDeadlineError } from '@/lib/db/read-retry'
import type { LoggingSession } from '@/lib/logs/execution/logging-session'

const { mockCheckRateLimit, sponsorshipAdmission } = vi.hoisted(() => ({
  sponsorshipAdmission: vi.fn(),
  mockCheckRateLimit: vi.fn(),
}))

vi.mock('@/lib/billing/sponsorships/records', () => ({
  readSponsorshipAdmission: sponsorshipAdmission,
}))
vi.mock('@sim/utils/helpers', () => utilsHelpersMock)
vi.mock('@/lib/auth/ban', () => authBanMock)
vi.mock('@/lib/billing/calculations/usage-monitor', () => billingUsageMonitorMock)
vi.mock('@/lib/billing/calculations/usage-reservation', () => billingUsageReservationMock)
vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)
vi.mock('@/lib/billing/core/usage-gate-cache', () => billingUsageGateCacheMock)
vi.mock('@/lib/billing/core/subscription', () => billingSubscriptionMock)
vi.mock('@/lib/core/execution-limits', () => executionLimitsMock)
vi.mock('@/lib/core/rate-limiter/rate-limiter', () => ({
  RateLimiter: vi.fn(function (this: unknown) {
    return { checkRateLimitWithSubscription: mockCheckRateLimit }
  }),
}))
vi.mock('@/lib/logs/execution/logging-session', () => loggingSessionMock)

import { getHighestPrioritySubscription } from '@/lib/billing/core/subscription'
import { preprocessExecution, WORKFLOW_NOT_DEPLOYED_CODE } from './preprocessing'

const { mockResolveBillingAttribution, mockResolveSystemBillingAttribution } =
  billingAttributionMockFns
const mockGetActivelyBannedUserIds = authBanMockFns.mockGetActivelyBannedUserIds
const mockCheckAttributedUsageLimits = billingUsageGateCacheMockFns.mockCheckExecutionUsageLimits
const mockReserveExecutionSlot = billingUsageReservationMockFns.mockReserveExecutionSlot

const ORGANIZATION_ATTRIBUTION = {
  actorUserId: 'actor-1',
  billedAccountUserId: 'owner-1',
  billingEntity: { type: 'organization' as const, id: 'org-1' },
  billingPeriod: {
    start: '2026-07-01T00:00:00.000Z',
    end: '2026-08-01T00:00:00.000Z',
  },
  organizationId: 'org-1',
  payerSubscription: {
    id: 'payer-sub-1',
    periodEnd: '2026-08-01T00:00:00.000Z',
    periodStart: '2026-07-01T00:00:00.000Z',
    plan: 'team_25000',
    referenceId: 'org-1',
    seats: 3,
    status: 'active',
  },
  workspaceId: 'workspace-1',
}

afterAll(() => {
  workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockReset()
})

beforeEach(() => {
  sponsorshipAdmission.mockReset().mockResolvedValue({ allowed: true })
  workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockResolvedValue({
    id: 'workflow-1',
    userId: 'creator-1',
    workspaceId: 'workspace-1',
    isDeployed: true,
  })
  mockResolveBillingAttribution.mockImplementation(
    ({ actorUserId, workspaceId }: { actorUserId: string; workspaceId: string }) => ({
      ...ORGANIZATION_ATTRIBUTION,
      actorUserId,
      workspaceId,
    })
  )
  mockResolveSystemBillingAttribution.mockImplementation((workspaceId: string) => ({
    ...ORGANIZATION_ATTRIBUTION,
    actorUserId: 'billed-account-1',
    billedAccountUserId: 'billed-account-1',
    workspaceId,
  }))
  mockCheckAttributedUsageLimits.mockResolvedValue({
    isExceeded: false,
    payerUsage: { currentUsage: 1, limit: 10 },
  })
  mockReserveExecutionSlot.mockResolvedValue({ reserved: true })
})

describe('preprocessExecution deployment checks', () => {
  type PrefetchedWorkflow = NonNullable<Parameters<typeof preprocessExecution>[0]['workflowRecord']>
  const prefetched = {
    id: 'workflow-1',
    userId: 'user-1',
    workspaceId: 'workspace-1',
    isDeployed: true,
    archivedAt: null,
  } as PrefetchedWorkflow

  it.each([
    { name: 'a missing workflow', active: null, workflowState: 'not_found' },
    {
      name: 'a prefetched archived workflow',
      workflowRecord: { ...prefetched, archivedAt: new Date() },
      workflowState: 'not_found',
    },
    {
      name: 'a workflow archived before the run started',
      active: null,
      workflowRecord: prefetched,
      workflowState: 'not_found',
    },
    {
      name: 'a workflow attached to no workspace',
      active: { ...prefetched, workspaceId: null },
      workflowState: 'not_attached',
    },
  ])(
    'marks $name as a workflow-state rejection',
    async ({ active, workflowRecord, workflowState }) => {
      if (active !== undefined)
        workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockResolvedValueOnce(active)

      const result = await preprocessExecution({
        workflowId: 'workflow-1',
        userId: 'user-1',
        triggerType: 'api',
        executionId: 'execution-1',
        requestId: 'request-1',
        checkDeployment: true,
        ...(workflowRecord ? { workflowRecord } : {}),
      })

      expect(result).toMatchObject({ success: false, error: { workflowState } })
    }
  )

  it('never marks a failed workflow read as a workflow-state rejection', async () => {
    workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockRejectedValue(new Error('read failed'))

    const result = await preprocessExecution({
      workflowId: 'workflow-1',
      userId: 'user-1',
      triggerType: 'api',
      executionId: 'execution-1',
      requestId: 'request-1',
      checkDeployment: true,
    })

    expect(result).toMatchObject({ success: false, error: { statusCode: 500 } })
    expect(result.success === false && result.error.workflowState).toBeUndefined()
  })

  it('returns a structured code when a required deployment is missing', async () => {
    workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockResolvedValueOnce({
      id: 'workflow-1',
      userId: 'user-1',
      workspaceId: 'workspace-1',
      isDeployed: false,
    })
    const result = await preprocessExecution({
      workflowId: 'workflow-1',
      userId: 'user-1',
      triggerType: 'copilot',
      executionId: 'execution-1',
      requestId: 'request-1',
      checkDeployment: true,
    })

    expect(result).toEqual({
      success: false,
      error: {
        message: 'Workflow is not deployed',
        statusCode: 403,
        code: WORKFLOW_NOT_DEPLOYED_CODE,
        workflowState: 'not_deployed',
      },
    })
  })
})

describe('preprocessExecution correlation logging', () => {
  it('preserves trigger correlation when logging preprocessing failures', async () => {
    mockResolveSystemBillingAttribution.mockRejectedValueOnce(
      new Error('Unable to resolve billing payer')
    )

    const loggingSession = {
      safeStart: vi.fn().mockResolvedValue(true),
      safeCompleteWithError: vi.fn().mockResolvedValue(undefined),
    }

    const correlation = {
      executionId: 'execution-1',
      requestId: 'request-1',
      source: 'schedule' as const,
      workflowId: 'workflow-1',
      scheduleId: 'schedule-1',
      triggerType: 'schedule',
      scheduledFor: '2025-01-01T00:00:00.000Z',
    }

    const result = await preprocessExecution({
      workflowId: 'workflow-1',
      userId: 'unknown',
      triggerType: 'schedule',
      executionId: 'execution-1',
      requestId: 'request-1',
      loggingSession: loggingSession as any,
      triggerData: { correlation },
      workflowRecord: {
        id: 'workflow-1',
        workspaceId: 'workspace-1',
        isDeployed: true,
      } as any,
    })

    expect(result).toMatchObject({
      success: false,
      error: {
        statusCode: 500,
      },
    })

    expect(loggingSession.safeStart).toHaveBeenCalledWith({
      userId: 'unknown',
      workspaceId: 'workspace-1',
      variables: {},
      triggerData: { correlation },
    })
  })
})

describe('preprocessExecution logPreprocessingErrors option', () => {
  const baseOptions = {
    workflowId: 'workflow-1',
    userId: 'owner-1',
    triggerType: 'workflow' as const,
    executionId: 'execution-1',
    requestId: 'request-1',
    checkDeployment: false,
    checkRateLimit: true,
    workflowRecord: { id: 'workflow-1', workspaceId: 'workspace-1', isDeployed: false } as any,
  }

  beforeEach(() => {
    vi.mocked(getHighestPrioritySubscription).mockResolvedValue({ plan: 'free' } as any)
    mockCheckAttributedUsageLimits.mockResolvedValue({
      isExceeded: false,
      payerUsage: { currentUsage: 1, limit: 10 },
    })
    mockCheckRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 100,
      resetAt: new Date(),
    })
  })

  it('suppresses preprocessing-error logging when logPreprocessingErrors is false', async () => {
    mockCheckAttributedUsageLimits.mockResolvedValueOnce({
      isExceeded: true,
      message: 'Usage limit exceeded. Please upgrade your plan to continue.',
      payerUsage: { currentUsage: 20, limit: 10 },
      scope: 'payer',
    })

    const loggingSession = {
      safeStart: vi.fn().mockResolvedValue(true),
      safeCompleteWithError: vi.fn().mockResolvedValue(undefined),
    }

    const result = await preprocessExecution({
      ...baseOptions,
      logPreprocessingErrors: false,
      loggingSession: loggingSession as any,
    })

    expect(result).toMatchObject({ success: false, error: { statusCode: 402 } })
    expect(loggingSession.safeStart).not.toHaveBeenCalled()
  })
})

describe('preprocessExecution suppressRetryableFailureLogs option', () => {
  const baseOptions = {
    workflowId: 'workflow-1',
    userId: 'owner-1',
    triggerType: 'webhook' as const,
    executionId: 'execution-1',
    requestId: 'request-1',
    checkDeployment: false,
    checkRateLimit: false,
    workspaceId: 'workspace-1',
  }

  function makeLoggingSession() {
    return {
      safeStart: vi.fn().mockResolvedValue(true),
      safeCompleteWithError: vi.fn().mockResolvedValue(undefined),
    }
  }

  /** Preprocessing only reaches `safeStart`/`safeCompleteWithError`, so the mock stands in for the full session. */
  function asLoggingSession(session: ReturnType<typeof makeLoggingSession>): LoggingSession {
    return session as unknown as LoggingSession
  }

  it('skips the failure row for a retryable infrastructure failure', async () => {
    workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockRejectedValue(
      Object.assign(new Error('write CONNECT_TIMEOUT'), { code: 'CONNECT_TIMEOUT' })
    )
    const loggingSession = makeLoggingSession()

    const result = await preprocessExecution({
      ...baseOptions,
      suppressRetryableFailureLogs: true,
      loggingSession: asLoggingSession(loggingSession),
    })

    expect(result).toMatchObject({
      success: false,
      error: {
        message: 'Internal error while fetching workflow',
        statusCode: 500,
        retryable: true,
      },
    })
    expect(loggingSession.safeStart).not.toHaveBeenCalled()
  })

  it('still records non-retryable failures while suppression is on', async () => {
    workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockRejectedValueOnce(
      new Error('column "unknown" does not exist')
    )
    const loggingSession = makeLoggingSession()

    const result = await preprocessExecution({
      ...baseOptions,
      suppressRetryableFailureLogs: true,
      loggingSession: asLoggingSession(loggingSession),
    })

    expect(result).toMatchObject({
      success: false,
      error: { statusCode: 500, retryable: false },
    })
    expect(loggingSession.safeStart).toHaveBeenCalled()
  })

  it('retries the workflow fetch before surfacing a transient failure', async () => {
    workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockRejectedValue(
      Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    )

    const result = await preprocessExecution({
      ...baseOptions,
      loggingSession: asLoggingSession(makeLoggingSession()),
    })

    expect(workflowAuthzMockFns.mockGetActiveWorkflowRecord).toHaveBeenCalledTimes(3)
    expect(result).toMatchObject({
      success: false,
      error: { message: 'Internal error while fetching workflow', retryable: true },
    })
  })

  it('records retryable failures when the option is absent', async () => {
    workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockRejectedValue(
      Object.assign(new Error('write CONNECT_TIMEOUT'), { code: 'CONNECT_TIMEOUT' })
    )
    const loggingSession = makeLoggingSession()

    const result = await preprocessExecution({
      ...baseOptions,
      loggingSession: asLoggingSession(loggingSession),
    })

    expect(result).toMatchObject({
      success: false,
      error: { statusCode: 500, retryable: true },
    })
    expect(loggingSession.safeStart).toHaveBeenCalled()
  })
})

describe('preprocessExecution ban gate', () => {
  const baseOptions = {
    workflowId: 'workflow-1',
    userId: 'owner-1',
    triggerType: 'workflow' as const,
    executionId: 'execution-1',
    requestId: 'request-1',
    checkDeployment: false,
    checkRateLimit: false,
    workflowRecord: { id: 'workflow-1', workspaceId: 'workspace-1', isDeployed: true } as any,
  }

  beforeEach(() => {
    mockGetActivelyBannedUserIds.mockResolvedValue([])
    vi.mocked(getHighestPrioritySubscription).mockResolvedValue({ plan: 'free' } as any)
    mockCheckAttributedUsageLimits.mockResolvedValue({
      isExceeded: false,
      payerUsage: { currentUsage: 1, limit: 10 },
    })
  })

  it('blocks execution with 403 when the actor is banned (ban wins over the parallel gates)', async () => {
    mockGetActivelyBannedUserIds.mockResolvedValue(['billed-account-1'])

    const loggingSession = {
      safeStart: vi.fn().mockResolvedValue(true),
      safeCompleteWithError: vi.fn().mockResolvedValue(undefined),
    }

    const result = await preprocessExecution({
      ...baseOptions,
      loggingSession: loggingSession as any,
    })

    expect(result).toMatchObject({
      success: false,
      error: { statusCode: 403, message: 'Account suspended' },
    })
    expect(loggingSession.safeStart).toHaveBeenCalled()
  })

  it('keeps the 404 for a missing workflow when the gates it overlaps would reject', async () => {
    workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockResolvedValueOnce(null)
    mockGetActivelyBannedUserIds.mockResolvedValue(['actor-1'])
    mockCheckAttributedUsageLimits.mockResolvedValue({
      isExceeded: true,
      payerUsage: { currentUsage: 11, limit: 10 },
    })

    const result = await preprocessExecution({
      ...baseOptions,
      workflowRecord: undefined,
      billingAttribution: ORGANIZATION_ATTRIBUTION,
    })

    expect(result).toMatchObject({
      success: false,
      error: { statusCode: 404, message: 'Workflow not found' },
    })
  })

  it('reports a serialized attribution for another workspace before any gate result', async () => {
    mockGetActivelyBannedUserIds.mockResolvedValue(['actor-1'])

    const result = await preprocessExecution({
      ...baseOptions,
      billingAttribution: { ...ORGANIZATION_ATTRIBUTION, workspaceId: 'workspace-2' },
    })

    expect(result).toMatchObject({
      success: false,
      error: { statusCode: 500, message: 'Error resolving billing account' },
    })
  })

  it('returns 403 (ban precedence) when ban, usage, and rate limit all fail simultaneously', async () => {
    mockGetActivelyBannedUserIds.mockResolvedValue(['billed-account-1'])
    mockCheckAttributedUsageLimits.mockResolvedValue({
      isExceeded: true,
      message: 'Usage limit exceeded. Please upgrade your plan to continue.',
      payerUsage: { currentUsage: 20, limit: 10 },
      scope: 'payer',
    })
    mockCheckRateLimit.mockResolvedValue({
      allowed: false,
      remaining: 0,
      resetAt: new Date(),
    })

    const loggingSession = {
      safeStart: vi.fn().mockResolvedValue(true),
      safeCompleteWithError: vi.fn().mockResolvedValue(undefined),
    }

    const result = await preprocessExecution({
      ...baseOptions,
      checkRateLimit: true,
      loggingSession: loggingSession as any,
    })

    expect(result).toMatchObject({
      success: false,
      error: { statusCode: 403, message: 'Account suspended' },
    })
    expect(mockCheckRateLimit).not.toHaveBeenCalled()
    expect(loggingSession.safeStart).toHaveBeenCalledOnce()
    expect(loggingSession.safeCompleteWithError).toHaveBeenCalledWith({
      error: {
        message: 'This account has been suspended. Workflow executions are blocked.',
        stackTrace: undefined,
      },
      traceSpans: [],
      skipCost: true,
    })
  })

  it('starts ban, subscription, and usage reads concurrently before rate limiting', async () => {
    let resolveBan!: (value: string[]) => void
    let resolveSubscription!: (value: { plan: string }) => void
    let resolveUsage!: (value: {
      isExceeded: boolean
      payerUsage: { currentUsage: number; limit: number }
    }) => void
    mockGetActivelyBannedUserIds.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        resolveBan = resolve
      })
    )
    vi.mocked(getHighestPrioritySubscription).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSubscription = resolve
      }) as never
    )
    mockCheckAttributedUsageLimits.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveUsage = resolve
      })
    )
    mockCheckRateLimit.mockResolvedValueOnce({
      allowed: true,
      remaining: 5,
      resetAt: new Date('2026-07-10T00:00:00.000Z'),
    })

    const resultPromise = preprocessExecution({
      ...baseOptions,
      checkRateLimit: true,
      skipConcurrencyReservation: true,
    })

    await vi
      .waitFor(() => {
        expect(mockGetActivelyBannedUserIds).toHaveBeenCalledOnce()
        expect(getHighestPrioritySubscription).toHaveBeenCalledOnce()
        expect(mockCheckAttributedUsageLimits).toHaveBeenCalledOnce()
        expect(mockCheckRateLimit).not.toHaveBeenCalled()
      })
      .finally(() => {
        resolveBan([])
        resolveSubscription({ plan: 'free' })
        resolveUsage({
          isExceeded: false,
          payerUsage: { currentUsage: 1, limit: 10 },
        })
      })

    await expect(resultPromise).resolves.toMatchObject({ success: true })
    expect(mockCheckRateLimit).toHaveBeenCalledOnce()
  })

  it('does not debit rate-limit quota when the ban gate rejects', async () => {
    mockGetActivelyBannedUserIds.mockResolvedValue(['billed-account-1'])

    const result = await preprocessExecution({ ...baseOptions, checkRateLimit: true })

    expect(result).toMatchObject({ success: false, error: { statusCode: 403 } })
    expect(mockCheckRateLimit).not.toHaveBeenCalled()
  })

  it('does not debit rate-limit quota when the usage gate rejects', async () => {
    mockCheckAttributedUsageLimits.mockResolvedValue({
      isExceeded: true,
      message: 'Usage limit exceeded. Please upgrade your plan to continue.',
      payerUsage: { currentUsage: 20, limit: 10 },
      scope: 'payer',
    })

    const result = await preprocessExecution({ ...baseOptions, checkRateLimit: true })

    expect(result).toMatchObject({ success: false, error: { statusCode: 402 } })
    expect(mockCheckRateLimit).not.toHaveBeenCalled()
  })

  it('consumes the rate-limit gate exactly once when the ban and usage gates pass', async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 5, resetAt: new Date() })

    const result = await preprocessExecution({
      ...baseOptions,
      checkRateLimit: true,
      skipConcurrencyReservation: true,
    })

    expect(result.success).toBe(true)
    expect(mockCheckRateLimit).toHaveBeenCalledTimes(1)
  })

  /** The default is the blocking one: an undeclared `userId` stays a candidate. */
  it('checks the actor and the caller-provided userId by default', async () => {
    const result = await preprocessExecution(baseOptions)

    expect(result.success).toBe(true)
    expect(mockGetActivelyBannedUserIds).toHaveBeenCalledTimes(1)
    expect(mockGetActivelyBannedUserIds).toHaveBeenCalledWith(['billed-account-1', 'owner-1'])
  })

  /**
   * Resume is the shape that must keep blocking: it passes the live
   * authenticated resumer as `userId` while attribution stays pinned to the
   * original actor across the pause, and deliberately leaves
   * `useAuthenticatedUserAsActor` false. Keying the gate on that flag excluded
   * exactly the person who just acted.
   */
  it('checks a live resumer whose captured attribution names a different actor', async () => {
    mockGetActivelyBannedUserIds.mockImplementation(async (ids: string[]) =>
      ids.filter((id) => id === 'suspended-resumer')
    )

    const result = await preprocessExecution({
      ...baseOptions,
      userId: 'suspended-resumer',
      billingAttribution: { ...ORGANIZATION_ATTRIBUTION, actorUserId: 'original-actor-1' } as any,
    })

    expect(mockGetActivelyBannedUserIds).toHaveBeenCalledWith([
      'original-actor-1',
      'suspended-resumer',
    ])
    expect(result).toMatchObject({
      success: false,
      error: { statusCode: 403, message: 'Account suspended' },
    })
  })

  it('excludes the "unknown" sentinel userId', async () => {
    const result = await preprocessExecution({ ...baseOptions, userId: 'unknown' })

    expect(result.success).toBe(true)
    expect(mockGetActivelyBannedUserIds).toHaveBeenCalledWith(['billed-account-1'])
  })

  /**
   * The webhook and deployed-chat shape: `userId` names the workflow owner or
   * the chat's creator, so a ban on them must not take down automation their
   * teammates depend on. Those call sites declare it explicitly rather than the
   * gate inferring it.
   */
  it('skips a userId the caller declares a stored reference', async () => {
    mockGetActivelyBannedUserIds.mockImplementation(async (ids: string[]) =>
      ids.filter((id) => id === 'creator-1')
    )

    const result = await preprocessExecution({
      ...baseOptions,
      userId: 'creator-1',
      userIdIsStoredReference: true,
    })

    expect(result.success).toBe(true)
    expect(mockGetActivelyBannedUserIds).toHaveBeenCalledWith(['billed-account-1'])
    expect(mockGetActivelyBannedUserIds.mock.calls[0][0]).not.toContain('creator-1')
  })

  it('fails closed with 500 when the ban check errors', async () => {
    mockGetActivelyBannedUserIds.mockRejectedValue(new Error('db down'))

    const loggingSession = {
      safeStart: vi.fn().mockResolvedValue(true),
      safeCompleteWithError: vi.fn().mockResolvedValue(undefined),
    }

    const result = await preprocessExecution({
      ...baseOptions,
      loggingSession: loggingSession as any,
    })

    expect(result).toMatchObject({
      success: false,
      error: { statusCode: 500 },
    })
  })
})

describe('preprocessExecution system attribution', () => {
  const baseOptions = {
    workflowId: 'workflow-1',
    userId: 'owner-1',
    triggerType: 'webhook' as const,
    executionId: 'execution-1',
    requestId: 'request-1',
    checkDeployment: false,
    checkRateLimit: false,
    skipConcurrencyReservation: true,
    workspaceId: 'workspace-1',
    workflowRecord: { id: 'workflow-1', workspaceId: 'workspace-1', isDeployed: true } as any,
  }

  beforeEach(() => {
    mockGetActivelyBannedUserIds.mockResolvedValue([])
    vi.mocked(getHighestPrioritySubscription).mockResolvedValue({ plan: 'free' } as any)
    mockCheckAttributedUsageLimits.mockResolvedValue({
      isExceeded: false,
      payerUsage: { currentUsage: 1, limit: 10 },
    })
  })

  it('resolves the system actor and payer atomically', async () => {
    mockResolveSystemBillingAttribution.mockResolvedValueOnce({
      ...ORGANIZATION_ATTRIBUTION,
      actorUserId: 'atomic-owner',
      billedAccountUserId: 'atomic-owner',
    })

    const result = await preprocessExecution(baseOptions)

    expect(result.success).toBe(true)
    expect(result).toMatchObject({
      actorUserId: 'atomic-owner',
      billingAttribution: {
        actorUserId: 'atomic-owner',
        billedAccountUserId: 'atomic-owner',
      },
    })
    expect(mockResolveSystemBillingAttribution).toHaveBeenCalledWith('workspace-1')
    expect(mockResolveBillingAttribution).not.toHaveBeenCalled()
  })
})

describe('preprocessExecution billing attribution', () => {
  const baseOptions = {
    workflowId: 'workflow-1',
    userId: 'external-actor',
    triggerType: 'api' as const,
    executionId: 'execution-1',
    requestId: 'request-1',
    checkDeployment: false,
    checkRateLimit: true,
    useAuthenticatedUserAsActor: true,
    workflowRecord: {
      id: 'workflow-1',
      userId: 'creator-1',
      workspaceId: 'workspace-1',
      isDeployed: true,
    } as any,
  }

  beforeEach(() => {
    mockGetActivelyBannedUserIds.mockResolvedValue([])
    vi.mocked(getHighestPrioritySubscription).mockResolvedValue({
      id: 'actor-subscription',
      plan: 'pro_100',
      referenceId: 'external-actor',
    } as any)
    mockCheckRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 10,
      resetAt: new Date('2026-07-10T00:00:00.000Z'),
    })
  })

  it.each([
    ['external session actor', 'external-actor'],
    ['personal API-key owner', 'personal-key-owner'],
    ['internal organization member', 'internal-member'],
  ])('keeps the %s as actor while the workspace organization pays', async (_label, actorUserId) => {
    const result = await preprocessExecution({ ...baseOptions, userId: actorUserId })

    expect(result).toMatchObject({
      success: true,
      actorUserId,
      actorSubscription: {
        id: 'actor-subscription',
      },
      billingAttribution: {
        actorUserId,
        billedAccountUserId: 'owner-1',
        billingEntity: { type: 'organization', id: 'org-1' },
      },
    })
    expect(mockResolveBillingAttribution).toHaveBeenCalledWith({
      actorUserId,
      workspaceId: 'workspace-1',
    })
    expect(mockCheckRateLimit).toHaveBeenCalledWith(
      actorUserId,
      expect.objectContaining({ id: 'actor-subscription' }),
      'api',
      false
    )
    expect(mockReserveExecutionSlot).toHaveBeenCalledWith({
      billingEntity: { type: 'organization', id: 'org-1' },
      reservationId: 'execution-1',
      plan: 'team_25000',
      currentUsage: 1,
      limit: 10,
    })
  })

  it('forwards the frozen Enterprise concurrency override to admission', async () => {
    const enterpriseAttribution = {
      ...ORGANIZATION_ATTRIBUTION,
      payerSubscription: {
        ...ORGANIZATION_ATTRIBUTION.payerSubscription,
        plan: 'enterprise',
        enterpriseConcurrencyLimit: 1250,
      },
    }

    const result = await preprocessExecution({
      ...baseOptions,
      userId: 'ignored-current-user',
      useAuthenticatedUserAsActor: false,
      billingAttribution: enterpriseAttribution,
    })

    expect(result.success).toBe(true)
    expect(mockReserveExecutionSlot).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: 'enterprise',
        enterpriseConcurrencyLimit: 1250,
      })
    )
  })

  it('reuses a serialized attribution snapshot without re-resolving the payer', async () => {
    const result = await preprocessExecution({
      ...baseOptions,
      userId: 'ignored-current-user',
      useAuthenticatedUserAsActor: false,
      billingAttribution: ORGANIZATION_ATTRIBUTION,
      skipConcurrencyReservation: true,
    })

    expect(result).toMatchObject({
      success: true,
      actorUserId: 'actor-1',
      billingAttribution: ORGANIZATION_ATTRIBUTION,
    })
    expect(mockResolveBillingAttribution).not.toHaveBeenCalled()
    expect(mockResolveSystemBillingAttribution).not.toHaveBeenCalled()
  })

  it('atomically reserves the exact organization member constraint from the usage snapshot', async () => {
    mockCheckAttributedUsageLimits.mockResolvedValueOnce({
      isExceeded: false,
      payerUsage: { currentUsage: 1, limit: 10 },
      memberUsage: { currentUsage: 2, limit: 3 },
    })
    mockReserveExecutionSlot.mockResolvedValueOnce({ reserved: true, created: true })

    const result = await preprocessExecution({
      ...baseOptions,
      billingAttribution: ORGANIZATION_ATTRIBUTION,
    })

    expect(result).toMatchObject({ success: true })
    expect(mockReserveExecutionSlot).toHaveBeenCalledWith({
      billingEntity: { type: 'organization', id: 'org-1' },
      reservationId: 'execution-1',
      plan: 'team_25000',
      currentUsage: 1,
      limit: 10,
      member: {
        organizationId: 'org-1',
        actorUserId: 'actor-1',
        currentUsage: 2,
        limit: 3,
      },
    })
  })

  it('reserves a resume attempt without changing its parent execution identity', async () => {
    mockReserveExecutionSlot.mockResolvedValueOnce({ reserved: true, created: true })

    const result = await preprocessExecution({
      ...baseOptions,
      executionId: 'parent-execution-1',
      reservationId: 'resume-entry-1',
      billingAttribution: ORGANIZATION_ATTRIBUTION,
    })

    expect(result).toMatchObject({ success: true })
    expect(mockReserveExecutionSlot).toHaveBeenCalledWith(
      expect.objectContaining({
        reservationId: 'resume-entry-1',
      })
    )
  })

  it.each([
    {
      reason: 'payer_concurrency' as const,
      statusCode: 429,
      code: ADMISSION_ERROR_CODE.RESERVATION_CONCURRENCY,
      retryable: true,
      /** A retryable denial must carry the descriptor's declared wait to the transport. */
      retryAfterMs: 5000,
      message: 'Too many concurrent executions',
    },
    {
      reason: 'payer_headroom' as const,
      statusCode: 402,
      code: ADMISSION_ERROR_CODE.RESERVATION_PAYER_HEADROOM,
      retryable: false,
      /** Waiting does not fix a billing limit, so no retry pacing is offered. */
      retryAfterMs: undefined,
      message: 'billing account has no guaranteed base-charge headroom',
    },
    {
      reason: 'member_headroom' as const,
      statusCode: 402,
      code: ADMISSION_ERROR_CODE.RESERVATION_MEMBER_HEADROOM,
      retryable: false,
      retryAfterMs: undefined,
      message: 'organization member usage limit has no guaranteed base-charge headroom',
    },
    {
      reason: 'payer_limit_reached' as const,
      statusCode: 402,
      code: ADMISSION_REJECTION_CODE.USAGE_LIMIT_EXCEEDED,
      retryable: false,
      retryAfterMs: undefined,
      message: 'Usage limit reached',
    },
    {
      reason: 'member_limit_reached' as const,
      statusCode: 402,
      code: ADMISSION_REJECTION_CODE.USAGE_LIMIT_EXCEEDED,
      retryable: false,
      retryAfterMs: undefined,
      message: 'organization member usage limit is reached',
    },
  ])(
    'maps $reason to stable admission metadata while retaining local wording',
    async ({ reason, statusCode, code, retryable, retryAfterMs, message }) => {
      mockCheckAttributedUsageLimits.mockResolvedValueOnce({
        isExceeded: false,
        payerUsage: { currentUsage: 1, limit: 10 },
        memberUsage: { currentUsage: 2, limit: 3 },
      })
      mockReserveExecutionSlot.mockResolvedValueOnce({
        reserved: false,
        reason,
      })

      const result = await preprocessExecution({
        ...baseOptions,
        billingAttribution: ORGANIZATION_ATTRIBUTION,
        logPreprocessingErrors: false,
      })

      expect(result).toMatchObject({
        success: false,
        error: {
          statusCode,
          code,
          retryable,
          cause: { code, constraint: reason },
        },
      })
      if (result.success) throw new Error('Expected preprocessing to reject the reservation')
      expect(result.error.message).toContain(message)
      expect(result.error.retryAfterMs).toBe(retryAfterMs)
    }
  )

  it('fails closed with retryable 503 when reservation infrastructure errors', async () => {
    mockReserveExecutionSlot.mockRejectedValueOnce(new Error('redis unavailable'))

    const result = await preprocessExecution({
      ...baseOptions,
      billingAttribution: ORGANIZATION_ATTRIBUTION,
      logPreprocessingErrors: false,
    })

    expect(result).toMatchObject({
      success: false,
      error: {
        statusCode: 503,
        retryable: true,
        retryAfterMs: 5000,
        code: ADMISSION_ERROR_CODE.RESERVATION_INFRASTRUCTURE,
        cause: { code: 'SERVICE_OVERLOADED' },
      },
    })
  })
})

describe('preprocessExecution webhook correlation logging', () => {
  beforeEach(() => {
    workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockResolvedValue({
      id: 'workflow-1',
      workspaceId: 'workspace-1',
      isDeployed: true,
    })
  })

  afterAll(() => {
    workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockReset()
  })

  it('preserves webhook correlation when logging preprocessing failures', async () => {
    mockResolveSystemBillingAttribution.mockRejectedValueOnce(
      new Error('Unable to resolve billing payer')
    )

    const loggingSession = {
      safeStart: vi.fn().mockResolvedValue(true),
      safeCompleteWithError: vi.fn().mockResolvedValue(undefined),
    }

    const correlation = {
      executionId: 'execution-webhook-1',
      requestId: 'request-webhook-1',
      source: 'webhook' as const,
      workflowId: 'workflow-1',
      webhookId: 'webhook-1',
      path: 'incoming/slack',
      provider: 'slack',
      triggerType: 'webhook',
    }

    const result = await preprocessExecution({
      workflowId: 'workflow-1',
      userId: 'unknown',
      triggerType: 'webhook',
      executionId: 'execution-webhook-1',
      requestId: 'request-webhook-1',
      loggingSession: loggingSession as any,
      triggerData: { correlation },
      workflowRecord: {
        id: 'workflow-1',
        workspaceId: 'workspace-1',
        isDeployed: true,
      } as any,
    })

    expect(result).toMatchObject({
      success: false,
      error: {
        statusCode: 500,
      },
    })

    expect(loggingSession.safeStart).toHaveBeenCalledWith({
      userId: 'unknown',
      workspaceId: 'workspace-1',
      variables: {},
      triggerData: { correlation },
    })
  })
})

describe('preprocessExecution admission rejection codes and blocked-run log throttling', () => {
  const refuse = (workflowId: string, options: Record<string, unknown> = {}) =>
    preprocessExecution({
      workflowId,
      userId: 'owner-1',
      userIdIsStoredReference: true,
      triggerType: 'webhook',
      executionId: `execution-${workflowId}`,
      requestId: 'request-1',
      checkRateLimit: false,
      ...options,
    })

  beforeEach(() => {
    const claimedKeys = new Set<string>()
    const redis = createMockRedis()
    redis.set.mockImplementation(async (key: string) => {
      if (claimedKeys.has(key)) return null
      claimedKeys.add(key)
      return 'OK'
    })
    redisConfigMockFns.mockGetRedisClient.mockReturnValue(redis)
    mockGetActivelyBannedUserIds.mockResolvedValue([])
    mockCheckAttributedUsageLimits.mockResolvedValue({
      isExceeded: true,
      message: 'Usage limit exceeded',
      payerUsage: { currentUsage: 12, limit: 10 },
    })
  })

  afterEach(resetRedisConfigMock)

  it.each([
    {
      gate: 'usage',
      arrange: () => {},
      expected: { statusCode: 402, code: ADMISSION_REJECTION_CODE.USAGE_LIMIT_EXCEEDED },
    },
    {
      gate: 'ban',
      arrange: () => mockGetActivelyBannedUserIds.mockResolvedValue(['billed-account-1']),
      expected: { statusCode: 403, code: ADMISSION_REJECTION_CODE.ACCOUNT_SUSPENDED },
    },
  ])('tags a $gate refusal with its stable code', async ({ arrange, expected }) => {
    arrange()
    const result = await refuse('workflow-1')
    expect(result).toMatchObject({ success: false, error: expected })
  })

  it('leaves an unreadable usage ledger untagged so unattended senders retry', async () => {
    mockCheckAttributedUsageLimits.mockResolvedValue({
      isExceeded: true,
      reason: 'usage_unavailable',
      message: 'Usage is temporarily unavailable',
      payerUsage: { currentUsage: 0, limit: 0 },
    })

    const result = await refuse('workflow-1')

    expect(result).toMatchObject({ success: false, error: { statusCode: 402 } })
    expect(result.success === false && result.error.code).toBeUndefined()
  })

  it('writes one error row for repeated refusals of a workflow by the same gate', async () => {
    const workflowId = 'workflow-1'

    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await refuse(workflowId, { throttleErrorLogs: true })).toMatchObject({
        success: false,
        error: { statusCode: 402 },
      })
    }

    expect(loggingSessionMockFns.mockSafeCompleteWithError).toHaveBeenCalledTimes(1)
  })

  it('logs one warning for repeated refusals of a workflow by the same gate', async () => {
    const workflowId = 'workflow-1'
    const logger = getMockLogger('ExecutionPreprocessing')
    logger.warn.mockClear()

    for (let attempt = 0; attempt < 3; attempt++) {
      await refuse(workflowId, { throttleErrorLogs: true })
    }

    expect(logger.warn).toHaveBeenCalledOnce()
    expect(logger.warn).toHaveBeenCalledWith(
      'Attributed usage gate blocked actor',
      expect.objectContaining({ workflowId })
    )
  })

  it('writes a row for a different gate refusing the same workflow inside the window', async () => {
    const workflowId = 'workflow-1'
    await refuse(workflowId, { throttleErrorLogs: true })
    mockGetActivelyBannedUserIds.mockResolvedValue(['billed-account-1'])
    await refuse(workflowId, { throttleErrorLogs: true })

    expect(loggingSessionMockFns.mockSafeCompleteWithError).toHaveBeenCalledTimes(2)
  })

  it('writes a row for each gate whose check fails without a code', async () => {
    const workflowId = 'workflow-1'
    mockGetActivelyBannedUserIds.mockRejectedValueOnce(new Error('ban lookup failed'))
    await refuse(workflowId, { throttleErrorLogs: true })
    mockCheckAttributedUsageLimits.mockRejectedValueOnce(new Error('usage lookup failed'))
    await refuse(workflowId, { throttleErrorLogs: true })

    expect(loggingSessionMockFns.mockSafeCompleteWithError).toHaveBeenCalledTimes(2)
  })

  it('writes every row when the caller does not ask for throttling', async () => {
    const workflowId = 'workflow-1'
    await refuse(workflowId)
    await refuse(workflowId)

    expect(loggingSessionMockFns.mockSafeCompleteWithError).toHaveBeenCalledTimes(2)
  })

  it('always completes a logging session the caller supplied', async () => {
    const workflowId = 'workflow-1'
    const loggingSession = {
      safeStart: vi.fn().mockResolvedValue(true),
      safeCompleteWithError: vi.fn().mockResolvedValue(undefined),
    }
    await refuse(workflowId, { throttleErrorLogs: true })
    await refuse(workflowId, {
      throttleErrorLogs: true,
      loggingSession: loggingSession as unknown as LoggingSession,
    })

    expect(loggingSession.safeCompleteWithError).toHaveBeenCalledOnce()
  })
})

describe('preprocessExecution usage gate retry classification for resumes', () => {
  const resumeAdmission = () =>
    preprocessExecution({
      workflowId: 'workflow-1',
      userId: 'actor-1',
      triggerType: 'manual',
      executionId: 'execution-1',
      requestId: 'request-1',
      checkRateLimit: false,
      checkDeployment: false,
      logPreprocessingErrors: false,
      workspaceId: 'workspace-1',
      billingAttribution: { ...ORGANIZATION_ATTRIBUTION, actorUserId: 'actor-1' },
      executionType: 'async',
    })

  beforeEach(() => {
    mockGetActivelyBannedUserIds.mockResolvedValue([])
  })

  it('marks a usage read that outlived its coalesced settle deadline retryable', async () => {
    mockCheckAttributedUsageLimits.mockImplementationOnce(() =>
      coalesceLocally('usage-gate:org-1', () => new Promise<never>(() => {}), 1)
    )

    const result = await resumeAdmission()

    expect(result).toMatchObject({
      success: false,
      error: {
        message: 'Unable to determine usage limits. Execution blocked for security.',
        statusCode: 500,
        retryable: true,
      },
    })
  })

  it('marks a usage read that exhausted its database read budget retryable', async () => {
    mockCheckAttributedUsageLimits.mockRejectedValueOnce(new DatabaseReadDeadlineError())

    const result = await resumeAdmission()

    expect(result).toMatchObject({
      success: false,
      error: { statusCode: 500, retryable: true },
    })
  })

  it('marks an unreadable usage ledger retryable without tagging it as over the limit', async () => {
    mockCheckAttributedUsageLimits.mockResolvedValueOnce({
      isExceeded: true,
      reason: 'usage_unavailable',
      message: 'Usage is temporarily unavailable',
      payerUsage: { currentUsage: 0, limit: 0 },
    })

    const result = await resumeAdmission()

    expect(result).toMatchObject({ success: false, error: { statusCode: 402, retryable: true } })
    expect(result.success === false && result.error.code).toBeUndefined()
  })

  it('keeps a payer genuinely over its limit non-retryable', async () => {
    mockCheckAttributedUsageLimits.mockResolvedValueOnce({
      isExceeded: true,
      message: 'Usage limit exceeded',
      payerUsage: { currentUsage: 12, limit: 10 },
    })

    const result = await resumeAdmission()

    expect(result).toMatchObject({
      success: false,
      error: { statusCode: 402, code: ADMISSION_REJECTION_CODE.USAGE_LIMIT_EXCEEDED },
    })
    expect(result.success === false && result.error.retryable).not.toBe(true)
  })
})

describe('sponsorship re-admission', () => {
  it.each([false, true])(
    'refuses current org expiry even when skipUsageLimits is %s',
    async (skipUsageLimits) => {
      sponsorshipAdmission.mockResolvedValue({
        allowed: false,
        code: 'SPONSORSHIP_UNAVAILABLE',
        usageUpgrade: {
          reason: 'sponsorship_expired',
          action: 'contact_organization_owner',
          organizationId: 'org-1',
          message: 'Organization access has expired',
        },
      })
      const result = await preprocessExecution({
        workflowId: 'workflow-1',
        userId: 'actor-1',
        triggerType: 'api',
        executionId: 'sponsor-execution',
        requestId: 'sponsor-request',
        skipUsageLimits,
      })
      expect(result).toMatchObject({
        success: false,
        error: { statusCode: 402, code: 'SPONSORSHIP_UNAVAILABLE' },
      })
      expect(sponsorshipAdmission).toHaveBeenCalledWith('org-1', 'billed-account-1')
    }
  )
})
