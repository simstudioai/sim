/**
 * Covers the `active -> disabled` edge detection that drives the auto-disable
 * email. `applyScheduleFailureUpdate` is the exported seam over the shared
 * guarded UPDATE, so asserting on it also pins the behavior of the trigger.dev
 * call sites that go through the same helper.
 */
import { dbChainMockFns, loggingSessionMock, resetDbChainMock } from '@sim/testing'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { notifyMock, preprocessMock, executeMock, loadDeploymentMock } = vi.hoisted(() => ({
  preprocessMock: vi.fn(),
  executeMock: vi.fn(),
  loadDeploymentMock: vi.fn(),
  notifyMock: vi.fn(() => Promise.resolve()),
}))

vi.mock('@/lib/execution/preprocessing', () => ({ preprocessExecution: preprocessMock }))
vi.mock('@/lib/workflows/executor/execution-core', () => ({ executeWorkflowCore: executeMock }))
vi.mock('@/lib/workflows/persistence/utils', () => ({
  loadDeployedWorkflowState: loadDeploymentMock,
  resolveDeployedRunVariables: vi.fn(),
}))
vi.mock('@/lib/logs/execution/logging-session', () => loggingSessionMock)

vi.mock('@/lib/workflows/schedules/disable-notifications', () => ({
  notifyScheduleAutoDisabled: notifyMock,
}))

// This module imports its tables from `@sim/db` directly, which the global mock
// does not re-export. Widen it rather than rewriting the source's imports.

import {
  applyScheduleFailureUpdate,
  buildScheduleCancellationUpdate,
  buildScheduleSuccessUpdate,
  classifyScheduleExecutionResult,
  executeScheduleJob,
  releaseScheduleLock,
} from '@/background/schedule-execution'

const BASE = {
  scheduleId: 'schedule-1',
  now: new Date('2025-01-01T00:00:00.000Z'),
  nextRunAt: new Date('2025-01-01T01:00:00.000Z'),
  expectedLastQueuedAt: new Date('2024-12-31T23:00:00.000Z'),
  requestId: 'req-1',
  context: 'test context',
}

afterAll(() => {
  resetDbChainMock()
})

describe('applyScheduleFailureUpdate', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('reports not disabled below the threshold (the 99-of-100 case)', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'schedule-1', status: 'active' }])

    const result = await applyScheduleFailureUpdate(BASE)

    expect(result).toEqual({ updated: true, disabled: null })
  })

  it('reports neither updated nor disabled when the claim guard matches no row', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([])

    const result = await applyScheduleFailureUpdate(BASE)

    expect(result).toEqual({ updated: false, disabled: null })
  })

  it("returns the disabling write's own failure count and timestamp for the notification", async () => {
    const disabledAt = new Date('2025-01-01T00:00:00.000Z')
    dbChainMockFns.returning.mockResolvedValueOnce([
      { id: 'schedule-1', status: 'disabled', failedCount: 100, updatedAt: disabledAt },
    ])

    const result = await applyScheduleFailureUpdate(BASE)

    expect(result).toEqual({ updated: true, disabled: { failedCount: 100, disabledAt } })
  })

  it('defers the email so an in-transaction caller can send it after commit', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'schedule-1', status: 'disabled' }])

    await applyScheduleFailureUpdate(BASE)

    expect(notifyMock).not.toHaveBeenCalled()
  })

  it('excludes already-disabled rows so a disable is reported at most once', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'schedule-1', status: 'disabled' }])

    await applyScheduleFailureUpdate(BASE)

    const condition = dbChainMockFns.where.mock.calls.at(-1)?.[0]
    expect(JSON.stringify(condition)).toContain('disabled')
  })
})

describe('releaseScheduleLock', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('never notifies, even when the row it releases is already disabled', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'schedule-1', status: 'disabled' }])

    const released = await releaseScheduleLock('schedule-1', 'req-1', new Date(), 'release')

    expect(released).toBe(true)
    expect(notifyMock).not.toHaveBeenCalled()
  })
})

describe('schedule cancellation accounting', () => {
  it('keeps a user cancellation distinct from a workflow failure', () => {
    expect(classifyScheduleExecutionResult({ success: false, status: 'cancelled' }, false)).toBe(
      'cancelled'
    )
  })

  it('uses the persisted cancellation CAS as the authoritative terminal outcome', () => {
    expect(
      classifyScheduleExecutionResult({ success: true, status: 'completed' }, false, 'cancelled')
    ).toBe('cancelled')
    expect(
      classifyScheduleExecutionResult({ success: false, status: 'cancelled' }, true, 'cancelled')
    ).toBe('cancelled')
  })

  it('advances cadence and releases the claim without changing failure accounting', () => {
    const now = new Date('2026-08-03T12:00:00.000Z')
    const nextRunAt = new Date('2026-08-03T13:00:00.000Z')

    expect(buildScheduleCancellationUpdate(now, nextRunAt)).toEqual({
      lastRanAt: now,
      updatedAt: now,
      nextRunAt,
      lastQueuedAt: null,
      infraRetryCount: 0,
    })
    expect(buildScheduleCancellationUpdate(now, nextRunAt)).not.toHaveProperty('failedCount')
    expect(buildScheduleCancellationUpdate(now, nextRunAt)).not.toHaveProperty('lastFailedAt')
  })

  it('advances cadence, releases the claim and clears failure accounting on success', () => {
    const now = new Date('2026-08-03T12:00:00.000Z')
    const nextRunAt = new Date('2026-08-03T13:00:00.000Z')

    expect(buildScheduleSuccessUpdate(now, nextRunAt)).toEqual({
      lastRanAt: now,
      updatedAt: now,
      nextRunAt,
      failedCount: 0,
      lastQueuedAt: null,
      infraRetryCount: 0,
    })
    expect(buildScheduleSuccessUpdate(now, nextRunAt)).not.toHaveProperty('lastFailedAt')
    expect(buildScheduleSuccessUpdate(now, nextRunAt)).not.toHaveProperty('status')
  })
})

it('skips an expired sponsored schedule without dispatch, failure increments, disablement or catch-up', async () => {
  resetDbChainMock()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-04T12:00:30Z'))
  try {
    dbChainMockFns.limit.mockResolvedValueOnce([
      {
        status: 'active',
        archivedAt: null,
        lastQueuedAt: new Date('2026-12-04T12:00:00Z'),
        deploymentVersionId: null,
      },
    ])
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'schedule', status: 'active' }])
    preprocessMock.mockResolvedValue({
      success: false,
      error: { statusCode: 402, code: 'SPONSORSHIP_UNAVAILABLE', message: 'Expired sponsorship' },
    })
    loadDeploymentMock.mockResolvedValue({
      blocks: { starter: { type: 'schedule', subBlocks: {} } },
    })
    executeMock.mockClear()
    await executeScheduleJob({
      scheduleId: 'schedule',
      workflowId: 'workflow',
      workspaceId: 'workspace',
      now: '2026-12-04T12:00:00Z',
      cronExpression: '* * * * *',
      failedCount: 99,
      billingAttribution: {
        actorUserId: 'owner',
        billedAccountUserId: 'owner',
        organizationId: 'org',
        workspaceId: 'workspace',
        billingEntity: { type: 'organization', id: 'org' },
        billingPeriod: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' },
        payerSubscription: null,
      },
    })
    expect(executeMock).not.toHaveBeenCalled()
    const updates = dbChainMockFns.set.mock.calls.map(([value]) => value)
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({
      lastQueuedAt: null,
      nextRunAt: new Date('2026-12-04T12:01:00Z'),
    })
    expect(updates[0]).not.toHaveProperty('failedCount')
    expect(updates[0]).not.toHaveProperty('status')
    expect(updates[0]).not.toHaveProperty('lastRanAt')
    expect(updates[0]).not.toHaveProperty('cronExpression')
  } finally {
    vi.useRealTimers()
  }
})
