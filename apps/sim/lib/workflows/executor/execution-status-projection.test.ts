/**
 * `logs.trace_spans` and `logs.cost` are PROJECTIONS, not gates — a group
 * withholds those fields from the response rather than refusing the read.
 *
 * The run-detail family applied none of it: a member whose group hides spend saw
 * `cost` blanked on the log list and then read `cost.total` on the run one click
 * deeper, and a member whose group hides execution detail got `finalOutput` and
 * `blockOutputs` back whole from both the internal executions route and
 * `/api/v2/workflows/{id}/runs/{runId}`. These run the real
 * `getWorkflowExecutionStatus` against the real `resolveLogFieldProjection` — the
 * same helper `readLogDetail` and the v1 routes resolve their flags through — so
 * they fail if this read stops projecting.
 */

import {
  dbChainMockFns,
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
  queueTableRows,
  resetDbChainMock,
  resetPermissionGroupScopeMock,
  schemaMock,
} from '@sim/testing'
import { asyncJobsMock, asyncJobsMockFns } from '@sim/testing/mocks/async-jobs.mock'
import { traceStoreMock, traceStoreMockFns } from '@sim/testing/mocks/trace-store.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authenticatedPerson, NO_PERSON } from '@/lib/permission-groups/governed-subject'

vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)

vi.mock('@/lib/core/async-jobs', () => asyncJobsMock)

vi.mock('@/lib/logs/execution/trace-store', () => traceStoreMock)

vi.mock('@/lib/workflows/executor/paused-execution-metadata', () => ({
  getAutomaticResumeWaitingMetadata: vi.fn().mockReturnValue(null),
}))

import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import {
  getProjectedWorkflowExecutionStatus,
  getWorkflowExecutionStatus,
} from '@/lib/workflows/executor/execution-status'

const mockGetJob = asyncJobsMockFns.mockJobQueue.getJob
const mockMaterializeForDisplayWithBlockOutputs =
  traceStoreMockFns.mockMaterializeExecutionDataForDisplayWithBlockOutputs

const BLOCK_ID = 'block-1'

function queueCompletedRun(placeholderBlockIds = new Set<string>()): void {
  queueTableRows(schemaMock.workflowExecutionLogs, [
    {
      executionId: 'execution-1',
      workflowId: 'workflow-1',
      workspaceId: 'workspace-1',
      status: 'completed',
      level: 'info',
      trigger: 'api',
      startedAt: new Date('2026-08-05T12:00:00.000Z'),
      endedAt: new Date('2026-08-05T12:00:01.000Z'),
      totalDurationMs: 1000,
      executionData: { executionState: {} },
      costTotal: '0.75',
    },
  ])
  queueTableRows(schemaMock.resumeQueue, [])
  queueTableRows(schemaMock.pausedExecutions, [])
  mockMaterializeForDisplayWithBlockOutputs.mockResolvedValueOnce({
    executionData: { finalOutput: { answer: 'a customer address' } },
    blockOutputs: new Map([[BLOCK_ID, { answer: 'a customer address' }]]),
    placeholderBlockIds,
  })
}

function readRun(viewerUserId: string | null | undefined) {
  return getWorkflowExecutionStatus({
    workflowId: 'workflow-1',
    executionId: 'execution-1',
    includeOutput: true,
    selectedOutputs: [BLOCK_ID],
    workspaceId: 'workspace-1',
    workspaceOrganizationId: 'organization-1',
    viewer: viewerUserId == null ? viewerUserId : authenticatedPerson(viewerUserId),
  })
}

function queueFailedRun(): void {
  queueTableRows(schemaMock.workflowExecutionLogs, [
    {
      executionId: 'execution-1',
      workflowId: 'workflow-1',
      workspaceId: 'workspace-1',
      status: 'failed',
      level: 'error',
      trigger: 'api',
      startedAt: new Date('2026-08-05T12:00:00.000Z'),
      endedAt: new Date('2026-08-05T12:00:01.000Z'),
      totalDurationMs: 1000,
      executionData: { executionState: {} },
      costTotal: '0.75',
    },
  ])
  queueTableRows(schemaMock.resumeQueue, [])
  queueTableRows(schemaMock.pausedExecutions, [])
  mockMaterializeForDisplayWithBlockOutputs.mockResolvedValueOnce({
    executionData: {
      error: 'Lookup: upstream returned 500',
      traceSpans: [
        {
          id: 'workflow-execution',
          name: 'Workflow Execution',
          type: 'workflow',
          status: 'error',
          children: [
            {
              id: 'span-1',
              name: 'Lookup',
              type: 'api',
              status: 'error',
              blockId: BLOCK_ID,
              executionOrder: 1,
            },
          ],
        },
      ],
    },
    blockOutputs: new Map(),
    placeholderBlockIds: new Set(),
  })
}

function readProjectedRun(viewerUserId: string | null | undefined, selectedOutputs: string[] = []) {
  return getProjectedWorkflowExecutionStatus({
    workflowId: 'workflow-1',
    executionId: 'execution-1',
    includeOutput: false,
    selectedOutputs,
    workspaceId: 'workspace-1',
    workspaceOrganizationId: 'organization-1',
    viewer: viewerUserId == null ? viewerUserId : authenticatedPerson(viewerUserId),
  })
}

describe('run-detail field projection', () => {
  beforeEach(() => {
    resetDbChainMock()
    resetPermissionGroupScopeMock()
    mockMaterializeForDisplayWithBlockOutputs.mockResolvedValue({
      executionData: {},
      blockOutputs: new Map(),
      placeholderBlockIds: new Set(),
    })
  })

  it('withholds the run total from a member whose group hides spend', async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      hideCostInfo: true,
    })
    queueCompletedRun()

    const status = await readRun('user-1')

    expect(status?.cost).toBeNull()
    expect(status?.status).toBe('completed')
    expect(status?.finalOutput).toEqual({ answer: 'a customer address' })
  })

  it('withholds the execution payloads from a member whose group hides trace spans', async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      hideTraceSpans: true,
    })
    queueCompletedRun()

    const status = await readRun('user-1')

    expect(status?.finalOutput).toBeNull()
    expect(status?.blockOutputs).toBeNull()
    expect(status?.cost).toEqual({ total: 0.75 })
    expect(JSON.stringify(status)).not.toContain('a customer address')
  })

  it("withholds from a workspace API key what its workspace's group hides", async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      hideCostInfo: true,
    })
    queueCompletedRun()

    const status = await getWorkflowExecutionStatus({
      workflowId: 'workflow-1',
      executionId: 'execution-1',
      includeOutput: true,
      selectedOutputs: [BLOCK_ID],
      workspaceId: 'workspace-1',
      workspaceOrganizationId: 'organization-1',
      viewer: NO_PERSON,
    })

    expect(status?.cost).toBeNull()
    expect(permissionGroupScopeMockFns.mockResolvePermissionGroupConfig).toHaveBeenCalledWith(
      NO_PERSON,
      'workspace-1',
      'organization-1'
    )
  })

  /** An executor delegation carries a role and no capabilities, so no group is resolved for it. */
  it('reads whole and resolves no group for a subjectless caller', async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      hideCostInfo: true,
      hideTraceSpans: true,
    })
    queueCompletedRun()

    const status = await readRun(undefined)

    expect(status?.cost).toEqual({ total: 0.75 })
    expect(status?.finalOutput).toEqual({ answer: 'a customer address' })
    expect(status?.blockOutputs).toEqual({ [BLOCK_ID]: { answer: 'a customer address' } })
    expect(permissionGroupScopeMockFns.mockResolvePermissionGroupConfig).not.toHaveBeenCalled()
  })

  it("names a failed run's failing block from its recorded trace", async () => {
    queueFailedRun()

    const projected = await readProjectedRun(undefined)

    expect(projected?.status.error).toBe('Lookup: upstream returned 500')
    expect(projected?.failedBlock).toEqual({
      blockId: BLOCK_ID,
      blockName: 'Lookup',
      blockType: 'api',
    })
  })

  it('withholds which blocks a dry run answered with placeholders from a member whose group hides trace spans', async () => {
    queueCompletedRun(new Set([BLOCK_ID]))
    expect((await readProjectedRun(undefined, [BLOCK_ID]))?.placeholderBlockIds).toEqual([BLOCK_ID])

    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      hideTraceSpans: true,
    })
    queueCompletedRun(new Set([BLOCK_ID]))
    expect((await readProjectedRun('user-1', [BLOCK_ID]))?.placeholderBlockIds).toBeNull()
  })

  it('withholds the failing block from a member whose group hides trace spans', async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      hideTraceSpans: true,
    })
    queueFailedRun()

    const projected = await readProjectedRun('user-1')

    expect(projected?.status.error).toBe('Lookup: upstream returned 500')
    expect(projected?.failedBlock).toBeNull()
  })

  /** The queue branch answers before any log row exists, and is projected too. */
  it('withholds a queued run output from a member whose group hides trace spans', async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      hideTraceSpans: true,
    })
    dbChainMockFns.limit.mockResolvedValueOnce([]).mockResolvedValueOnce([])
    mockGetJob.mockResolvedValue({
      status: 'completed',
      createdAt: new Date('2026-08-05T12:00:00.000Z'),
      completedAt: new Date('2026-08-05T12:00:01.000Z'),
      output: { output: { answer: 'a customer address' } },
      metadata: { workflowId: 'workflow-1', correlation: { triggerType: 'api' } },
    })

    const status = await readRun('user-1')

    expect(status?.status).toBe('completed')
    expect(status?.finalOutput).toBeNull()
  })
})
