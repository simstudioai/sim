import {
  billingAttributionMock,
  billingAttributionMockFns,
} from '@sim/testing/mocks/billing-attribution.mock'
import {
  humanInTheLoopManagerMock,
  humanInTheLoopManagerMockFns,
} from '@sim/testing/mocks/human-in-the-loop-manager.mock'
import {
  tableRowsServiceMock,
  tableRowsServiceMockFns,
} from '@sim/testing/mocks/table-rows-service.mock'
import { tableServiceMock, tableServiceMockFns } from '@sim/testing/mocks/table-service.mock'
import {
  tableWorkflowColumnsMock,
  tableWorkflowColumnsMockFns,
} from '@sim/testing/mocks/table-workflow-columns.mock'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  snapshotFromJson: vi.fn(),
  withCascadeLock: vi.fn(),
  writeWorkflowGroupState: vi.fn(),
  createWorkflowCellProgressWriter: vi.fn(),
  runRowCascadeLoop: vi.fn(),
  readStampedCapabilitySubject: vi.fn(),
}))

vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)
vi.mock('@/lib/table/cascade-lock', () => ({ withCascadeLock: hoisted.withCascadeLock }))
vi.mock('@/lib/table/deps', () => ({ isExecCancelled: () => false }))
vi.mock('@/lib/table/workflow-columns', () => tableWorkflowColumnsMock)
vi.mock('@/lib/table/service', () => tableServiceMock)
vi.mock('@/lib/table/rows/service', () => tableRowsServiceMock)
vi.mock('@/lib/table/rows/executions', () => ({
  readStampedCapabilitySubject: hoisted.readStampedCapabilitySubject,
}))
vi.mock('@/lib/table/cell-write', () => ({
  buildCancelledExecution: vi.fn(),
  createWorkflowCellProgressWriter: hoisted.createWorkflowCellProgressWriter,
  writeWorkflowGroupState: hoisted.writeWorkflowGroupState,
}))
vi.mock('@/lib/table/workflow-cell-result', () => ({
  classifyWorkflowCellTerminalResult: () => ({ status: 'completed', error: null }),
}))
vi.mock('@/background/workflow-column-execution', () => ({
  runRowCascadeLoop: hoisted.runRowCascadeLoop,
}))
vi.mock('@/lib/workflows/executor/human-in-the-loop-manager', () => humanInTheLoopManagerMock)
vi.mock('@/executor/execution/snapshot', () => ({
  ExecutionSnapshot: { fromJSON: hoisted.snapshotFromJson },
}))

import { RESUME_FAILED_REASON } from '@/lib/core/async-jobs/readable-error'
import type { FailedResumeOutcome } from '@/lib/workflows/executor/human-in-the-loop-manager'
import { executeResumeJob, type ResumeExecutionPayload } from '@/background/resume-execution'

const mocks = {
  ...hoisted,
  getPausedExecutionById: humanInTheLoopManagerMockFns.mockGetPausedExecutionById,
  startResumeExecution: humanInTheLoopManagerMockFns.mockStartResumeExecution,
  createResumeAttemptTimeoutController:
    humanInTheLoopManagerMockFns.mockCreateResumeAttemptTimeoutController,
  findCellContextByExecutionId: tableWorkflowColumnsMockFns.mockFindCellContextByExecutionId,
  pickNextEligibleGroupForRow: tableWorkflowColumnsMockFns.mockPickNextEligibleGroupForRow,
  getRowById: tableRowsServiceMockFns.mockGetRowById,
}

const mockGetTableById = tableServiceMockFns.mockGetTableById
billingAttributionMockFns.mockBillingAttributionsEqual.mockReturnValue(true)

const PAYLOAD: ResumeExecutionPayload = {
  resumeEntryId: 'resume-entry-1',
  resumeExecutionId: 'resume-execution-1',
  pausedExecutionId: 'paused-execution-1',
  contextId: 'context-1',
  resumeInput: {},
  /** The resumer / attribution — deliberately NOT the gate's subject. */
  userId: 'workspace-billing-owner',
  workflowId: 'workflow-1',
  parentExecutionId: 'parent-execution-1',
}

const GROUP = {
  id: 'group-1',
  type: 'workflow',
  workflowId: 'workflow-1',
  outputs: [],
  inputMappings: [],
}
const NEXT_GROUP = { ...GROUP, id: 'group-2' }
/** A value the run resolved from a secret. */
const RESOLVED_SECRET = 'resolved-secret-value'
const TABLE = {
  id: 'table-1',
  name: 'Table',
  workspaceId: 'workspace-1',
  schema: { columns: [], workflowGroups: [GROUP, NEXT_GROUP] },
}

describe('resuming a paused table cell', () => {
  /** The resume worker resolves its collaborators with dynamic imports. */
  beforeAll(async () => {
    await Promise.all([
      import('@/lib/table/cell-write'),
      import('@/lib/table/rows/executions'),
      import('@/lib/table/rows/service'),
      import('@/lib/table/service'),
      import('@/lib/table/workflow-columns'),
      import('@/background/workflow-column-execution'),
    ])
  }, 60_000)

  beforeEach(() => {
    mocks.getPausedExecutionById.mockResolvedValue({ executionSnapshot: { snapshot: {} } })
    mocks.createResumeAttemptTimeoutController.mockReturnValue({
      signal: new AbortController().signal,
      cleanup: vi.fn(),
      abort: vi.fn(),
      isTimedOut: () => false,
      timeoutMs: 5_000,
    })
    mocks.snapshotFromJson.mockReturnValue({
      metadata: {
        billingAttribution: {
          actorUserId: 'workspace-billing-owner',
          workspaceId: 'workspace-1',
        },
      },
    })
    mocks.findCellContextByExecutionId.mockResolvedValue({
      tableId: 'table-1',
      tableName: 'Table',
      rowId: 'row-1',
      groupId: 'group-1',
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      capabilityGovernedUserId: 'requesting-member',
    })
    mockGetTableById.mockResolvedValue(TABLE)
    mocks.getRowById.mockResolvedValue({ id: 'row-1', data: {}, executions: {} })
    mocks.pickNextEligibleGroupForRow.mockReturnValue(NEXT_GROUP)
    mocks.readStampedCapabilitySubject.mockResolvedValue({
      capabilityGovernedUserId: 'other-dispatchers-member',
      capabilityGovernedHoldsGrants: true,
    })
    mocks.writeWorkflowGroupState.mockResolvedValue('wrote')
    mocks.createWorkflowCellProgressWriter.mockReturnValue({
      onBlockComplete: vi.fn(),
      finish: vi.fn(),
      getEventOutputs: () => ({}),
      getPendingDataPatch: () => ({}),
      getBlockErrors: () => ({}),
      getPendingSecretProvenance: () => undefined,
    })
    mocks.startResumeExecution.mockResolvedValue({
      success: true,
      status: 'completed',
      output: {},
    })
    mocks.withCascadeLock.mockImplementation(
      async (
        _tableId: string,
        _rowId: string,
        _executionId: string,
        fn: () => Promise<unknown>
      ) => ({
        status: 'ran',
        result: await fn(),
      })
    )
  })

  /**
   * The scenario the gate exists for: the cell was stamped with the person
   * whose group denies a tool, then paused on a wait block. If the subject does
   * not survive the pause, the cascade the resume drives runs ungated and the
   * denied tool executes.
   */
  it('drives the post-resume cascade under the subject stamped before the pause', async () => {
    await executeResumeJob(PAYLOAD)

    expect(mocks.runRowCascadeLoop).toHaveBeenCalledTimes(1)
    const [cascadePayload] = mocks.runRowCascadeLoop.mock.calls[0]
    expect(cascadePayload.capabilityGovernedUserId).toBe('requesting-member')
    expect(cascadePayload.capabilityGovernedUserId).not.toBe(PAYLOAD.userId)
  }, 20_000)

  /**
   * The next group is not a dependency this cascade satisfied — it carries
   * another dispatch's unclaimed pre-stamp, an explicit request from someone
   * else that this cascade happens to be draining. Carrying the paused cell's
   * subject into it would run a stranger's request under the wrong denylist,
   * which is the decision both drain points in `workflow-column-execution.ts`
   * already make off the stamp.
   */
  it('runs another dispatch’s queued marker under the subject stamped with it', async () => {
    mocks.getRowById.mockResolvedValue({
      id: 'row-1',
      data: {},
      executions: { 'group-2': { status: 'pending', executionId: null, workflowId: 'workflow-1' } },
    })

    await executeResumeJob(PAYLOAD)

    expect(mocks.readStampedCapabilitySubject).toHaveBeenCalledWith('row-1', 'group-2')
    const [cascadePayload] = mocks.runRowCascadeLoop.mock.calls[0]
    expect(cascadePayload.capabilityGovernedUserId).toBe('other-dispatchers-member')
  }, 20_000)

  /** A claimed cell is ordinary dependency work and keeps the paused subject. */
  it('keeps the paused cell’s subject for a marker another worker already claimed', async () => {
    mocks.getRowById.mockResolvedValue({
      id: 'row-1',
      data: {},
      executions: {
        'group-2': { status: 'pending', executionId: 'execution-9', workflowId: 'workflow-1' },
      },
    })

    await executeResumeJob(PAYLOAD)

    expect(mocks.readStampedCapabilitySubject).not.toHaveBeenCalled()
    const [cascadePayload] = mocks.runRowCascadeLoop.mock.calls[0]
    expect(cascadePayload.capabilityGovernedUserId).toBe('requesting-member')
  }, 20_000)

  describe('when the resume throws', () => {
    /** Downstream groups the row's cascade started after the resume. */
    let startedGroups: string[]

    beforeEach(() => {
      startedGroups = []
      mocks.runRowCascadeLoop.mockImplementation(async (payload: { groupId: string }) => {
        startedGroups.push(payload.groupId)
      })
    })

    /** The execution state the last cell write persisted. */
    function lastCellExecutionState() {
      const [, payload] = mocks.writeWorkflowGroupState.mock.calls.at(-1) ?? []
      return payload?.executionState
    }

    /**
     * Fails the resume the way the manager does: report each block that ran, settle,
     * report the outcome (a failing handler is logged, never rethrown), and rethrow
     * the attempt's error.
     */
    function failResume(
      outcome: FailedResumeOutcome,
      error: Error,
      blockOutputs: Record<string, unknown> = {}
    ) {
      mocks.startResumeExecution.mockImplementationOnce(
        async ({
          onBlockComplete,
          onAttemptFailed,
        }: {
          onBlockComplete?: (blockId: string, data: { output: unknown }) => Promise<void>
          onAttemptFailed?: (outcome: FailedResumeOutcome, error: unknown) => Promise<void>
        }) => {
          for (const [blockId, output] of Object.entries(blockOutputs)) {
            await onBlockComplete?.(blockId, { output })
          }
          await onAttemptFailed?.(outcome, error).catch(() => undefined)
          throw error
        }
      )
    }

    /** Keeps each block's error as the cell writer does, so the final write sees them. */
    function recordBlockErrors() {
      const blockErrors: Record<string, string> = {}
      mocks.createWorkflowCellProgressWriter.mockReturnValueOnce({
        onBlockComplete: async (blockId: string, data: { output: { error?: string } }) => {
          if (data.output.error) blockErrors[blockId] = data.output.error
        },
        finish: vi.fn(),
        getEventOutputs: () => ({}),
        getPendingDataPatch: () => ({}),
        getBlockErrors: () => ({ ...blockErrors }),
        getPendingSecretProvenance: () => undefined,
      })
    }

    /**
     * The thrown error and the failing block's error can each repeat a value the
     * run resolved; the run log holds them redacted.
     */
    it('marks the cell and its failed block with a fixed reason when the resume failed the execution', async () => {
      const runFailure = new Error(`Request to ${RESOLVED_SECRET} failed`)
      recordBlockErrors()
      failResume('execution_failed', runFailure, { request: { error: runFailure.message } })

      await expect(executeResumeJob(PAYLOAD)).rejects.toBe(runFailure)

      const finalState = lastCellExecutionState()
      expect(finalState).toMatchObject({
        status: 'error',
        executionId: 'parent-execution-1',
        error: RESUME_FAILED_REASON,
        blockErrors: { request: RESUME_FAILED_REASON },
      })
      expect(JSON.stringify(finalState)).not.toContain(RESOLVED_SECRET)
    }, 20_000)

    it('marks the cell completed when the run completed before a later step failed', async () => {
      const bookkeepingFailure = new Error('Database unavailable')
      failResume('execution_completed', bookkeepingFailure)

      await expect(executeResumeJob(PAYLOAD)).rejects.toBe(bookkeepingFailure)

      expect(lastCellExecutionState()).toMatchObject({
        status: 'completed',
        executionId: 'parent-execution-1',
        error: null,
      })
      expect(startedGroups).toEqual([NEXT_GROUP.id])
    }, 20_000)

    it('does not continue the cascade when the completed cell could not be saved', async () => {
      const bookkeepingFailure = new Error('Database unavailable')
      failResume('execution_completed', bookkeepingFailure)
      mocks.writeWorkflowGroupState.mockRejectedValueOnce(new Error('Cell write failed'))

      await expect(executeResumeJob(PAYLOAD)).rejects.toBe(bookkeepingFailure)

      expect(startedGroups).toEqual([])
    }, 20_000)

    it('does not continue the cascade when the resume failed the execution', async () => {
      const runFailure = new Error('Block failed')
      failResume('execution_failed', runFailure)

      await expect(executeResumeJob(PAYLOAD)).rejects.toBe(runFailure)

      expect(startedGroups).toEqual([])
    }, 20_000)

    it('puts the cell back to paused when the pause stayed resumable', async () => {
      const admissionRefusal = new Error('Execution can no longer be resumed')
      failResume('pause_retained', admissionRefusal)

      await expect(executeResumeJob(PAYLOAD)).rejects.toBe(admissionRefusal)

      expect(lastCellExecutionState()).toMatchObject({
        status: 'pending',
        executionId: 'parent-execution-1',
        jobId: 'paused-parent-execution-1',
      })
    }, 20_000)
  })
})
