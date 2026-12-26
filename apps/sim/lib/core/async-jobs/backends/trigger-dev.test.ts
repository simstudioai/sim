import { idempotencyKey } from '@sim/db/schema'
import {
  asyncJobsRegionMock,
  asyncJobsRegionMockFns,
} from '@sim/testing/mocks/async-jobs-region.mock'
import { dbChainMockFns, queueTableRows } from '@sim/testing/mocks/database.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import {
  MockTriggerApiError as MockApiError,
  triggerSdkMockFns,
} from '@sim/testing/mocks/trigger-sdk.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockRecordCancellationResult } = vi.hoisted(() => ({
  mockRecordCancellationResult: vi.fn(),
}))

vi.mock('@/lib/core/execution-limits/metrics', () => ({
  recordExecutionCancellationBackendResult: mockRecordCancellationResult,
}))

vi.mock('@/lib/core/async-jobs/region', () => asyncJobsRegionMock)

import { TriggerDevJobQueue } from '@/lib/core/async-jobs/backends/trigger-dev'
import { readableJobError } from '@/lib/core/async-jobs/readable-error'
import { buildRecordedJobFailureResult } from '@/lib/core/async-jobs/recorded-failure'
import { AsyncJobEnqueueError, JOB_PENDING_RETENTION_HOURS } from '@/lib/core/async-jobs/types'

const {
  mockRunsCancel: mockCancel,
  mockRunsList: mockList,
  mockRunsRetrieve: mockRetrieve,
  mockTasksTrigger: mockTrigger,
} = triggerSdkMockFns

const mockLogger = getMockLogger('TriggerDevJobQueue')
const mockResolveTriggerRegion = asyncJobsRegionMockFns.mockResolveTriggerRegion

interface MockListedRun {
  id: string
  tags: string[]
  taskIdentifier?: string
}

function createListPage(items: MockListedRun[]) {
  const runs = items.map((item) => ({
    taskIdentifier: 'workflow-execution',
    ...item,
  }))
  return {
    data: runs,
    async *[Symbol.asyncIterator]() {
      for (const item of runs) yield item
    },
  }
}

function createPaginatedList(pages: MockListedRun[][]) {
  const normalizedPages = pages.map((page) =>
    page.map((item) => ({ taskIdentifier: 'workflow-execution', ...item }))
  )
  return {
    data: normalizedPages[0] ?? [],
    async *[Symbol.asyncIterator]() {
      for (const page of normalizedPages) {
        for (const item of page) yield item
      }
    },
  }
}

describe('TriggerDevJobQueue enqueue', () => {
  beforeEach(() => {
    mockResolveTriggerRegion.mockResolvedValue('us-east-1')
    mockTrigger.mockResolvedValue({ id: 'run-1' })
  })

  it('uses the provided job ID as the Trigger.dev idempotency key', async () => {
    const queue = new TriggerDevJobQueue()

    await expect(
      queue.enqueue('workflow-execution', { executionId: 'execution-1' }, { jobId: 'workflow:1' })
    ).resolves.toBe('run-1')

    expect(mockTrigger).toHaveBeenCalledWith(
      'workflow-execution',
      { executionId: 'execution-1' },
      expect.objectContaining({
        idempotencyKey: 'workflow:1',
        idempotencyKeyTTL: '14d',
      })
    )
  })

  it('passes the execution timeout and execution ID tag to Trigger.dev', async () => {
    const queue = new TriggerDevJobQueue()

    await queue.enqueue(
      'workflow-execution',
      { executionId: 'execution-1' },
      {
        maxDurationSeconds: 3600,
        metadata: {
          correlation: {
            executionId: 'execution-1',
            requestId: 'request-1',
            source: 'workflow',
            workflowId: 'workflow-1',
          },
        },
      }
    )

    expect(mockTrigger).toHaveBeenCalledWith(
      'workflow-execution',
      expect.objectContaining({ executionId: 'execution-1' }),
      expect.objectContaining({
        maxDuration: 3600,
        tags: expect.arrayContaining(['executionId:execution-1', 'workflowId:workflow-1']),
      })
    )
  })

  it('hashes a long execution ID into a valid Trigger.dev tag', async () => {
    const queue = new TriggerDevJobQueue()
    const executionId = 'execution-'.padEnd(128, 'x')

    await queue.enqueue(
      'workflow-execution',
      { executionId },
      {
        metadata: {
          correlation: {
            executionId,
            requestId: 'request-1',
            source: 'workflow',
            workflowId: 'workflow-1',
          },
        },
      }
    )

    const triggerOptions = mockTrigger.mock.calls[0]?.[2] as { tags?: string[] }
    const executionTag = triggerOptions.tags?.find((tag) => tag.startsWith('executionId'))
    expect(executionTag).toMatch(/^executionIdHash:[a-f0-9]{64}$/)
    expect(executionTag?.length).toBeLessThanOrEqual(128)
  })

  it.each([1.5, 4])(
    'rejects invalid execution timeout %s before triggering a run',
    async (maxDurationSeconds) => {
      const queue = new TriggerDevJobQueue()

      const error = await queue
        .enqueue('workflow-execution', {}, { maxDurationSeconds })
        .catch((cause: unknown) => cause)

      expect(error).toMatchObject({ acceptance: 'rejected', retryable: false })
      expect(mockTrigger).not.toHaveBeenCalled()
    }
  )

  it('validates an entire batch before triggering its first run', async () => {
    const queue = new TriggerDevJobQueue()

    await expect(
      queue.batchEnqueue('workflow-execution', [
        { payload: {}, options: { maxDurationSeconds: 60 } },
        { payload: {}, options: { maxDurationSeconds: 1.5 } },
      ])
    ).rejects.toMatchObject({ acceptance: 'rejected', retryable: false })

    expect(mockTrigger).not.toHaveBeenCalled()
  })

  it('preserves ambiguous acceptance when the run receipt cannot be persisted', async () => {
    dbChainMockFns.onConflictDoUpdate.mockRejectedValueOnce(new Error('database unavailable'))
    await expect(
      new TriggerDevJobQueue().enqueue('workflow-execution', {}, { jobId: 'workflow:1' })
    ).rejects.toMatchObject({ acceptance: 'unknown', retryable: true })
  })

  it('classifies a client response as proven non-acceptance', async () => {
    mockTrigger.mockRejectedValueOnce(new MockApiError(422, 'invalid payload'))
    const queue = new TriggerDevJobQueue()

    const error = await queue
      .enqueue('workflow-execution', {}, { jobId: 'workflow:1' })
      .catch((cause: unknown) => cause)

    expect(error).toBeInstanceOf(AsyncJobEnqueueError)
    expect(error).toMatchObject({
      acceptance: 'rejected',
      retryable: false,
    })
  })

  it('classifies a server response as ambiguous and retryable', async () => {
    mockTrigger.mockRejectedValueOnce(new MockApiError(503, 'service unavailable'))
    const queue = new TriggerDevJobQueue()

    const error = await queue
      .enqueue('workflow-execution', {}, { jobId: 'workflow:1' })
      .catch((cause: unknown) => cause)

    expect(error).toBeInstanceOf(AsyncJobEnqueueError)
    expect(error).toMatchObject({
      acceptance: 'unknown',
      retryable: true,
    })
  })

  it('classifies region resolution failure as proven non-acceptance', async () => {
    mockResolveTriggerRegion.mockRejectedValueOnce(new Error('region unavailable'))
    const queue = new TriggerDevJobQueue()

    const error = await queue
      .enqueue('workflow-execution', {}, { jobId: 'workflow:1' })
      .catch((cause: unknown) => cause)

    expect(error).toBeInstanceOf(AsyncJobEnqueueError)
    expect(error).toMatchObject({
      acceptance: 'rejected',
      retryable: true,
    })
    expect(mockTrigger).not.toHaveBeenCalled()
  })
})

describe('TriggerDevJobQueue status mapping', () => {
  it('dates a run cancelled before it was dequeued by its last transition', async () => {
    mockRetrieve.mockResolvedValueOnce({
      id: 'run_1',
      payload: {},
      status: 'CANCELED',
      taskIdentifier: 'workflow-execution',
      createdAt: new Date('2026-08-05T12:00:00.000Z'),
      updatedAt: new Date('2026-08-05T12:00:02.000Z'),
    })
    const queue = new TriggerDevJobQueue()

    await expect(queue.getJob('run_1')).resolves.toMatchObject({
      status: 'cancelled',
      startedAt: undefined,
      completedAt: new Date('2026-08-05T12:00:02.000Z'),
    })
  })

  it('prefers the reported finish over the last transition once the run has drained', async () => {
    mockRetrieve.mockResolvedValueOnce({
      id: 'run_1',
      payload: {},
      status: 'COMPLETED',
      taskIdentifier: 'workflow-execution',
      createdAt: new Date('2026-08-05T12:00:00.000Z'),
      startedAt: new Date('2026-08-05T12:00:01.000Z'),
      finishedAt: new Date('2026-08-05T12:00:04.000Z'),
      updatedAt: new Date('2026-08-05T12:00:09.000Z'),
    })
    const queue = new TriggerDevJobQueue()

    await expect(queue.getJob('run_1')).resolves.toMatchObject({
      status: 'completed',
      completedAt: new Date('2026-08-05T12:00:04.000Z'),
    })
  })

  describe('a workflow run that completed with a recorded failure', () => {
    const runTimes = {
      createdAt: new Date('2026-08-05T12:00:00.000Z'),
      startedAt: new Date('2026-08-05T12:00:01.000Z'),
      finishedAt: new Date('2026-08-05T12:00:04.000Z'),
      updatedAt: new Date('2026-08-05T12:00:05.000Z'),
    }
    const payload = { workflowId: 'workflow-1', userId: 'user-1' }

    it('reads exactly as the failed run it was before the runner stopped throwing', async () => {
      mockRetrieve.mockResolvedValueOnce({
        id: 'run_1',
        payload,
        status: 'FAILED',
        taskIdentifier: 'workflow-execution',
        error: { message: 'No start block found' },
        ...runTimes,
      })
      mockRetrieve.mockResolvedValueOnce({
        id: 'run_1',
        payload,
        status: 'COMPLETED',
        taskIdentifier: 'workflow-execution',
        output: buildRecordedJobFailureResult({
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          error: 'No start block found',
        }),
        ...runTimes,
      })
      const queue = new TriggerDevJobQueue()

      const failedRun = await queue.getJob('run_1')
      const recordedFailure = await queue.getJob('run_1')

      expect(failedRun).toMatchObject({ status: 'failed', error: 'No start block found' })
      /** Plus whether Sim wrote the error, which a thrown error has nowhere to carry. */
      expect(recordedFailure).toStrictEqual({ ...failedRun, errorWrittenBySim: false })
    })

    it.each([
      {
        name: 'a webhook run that reported an unsuccessful execution',
        taskIdentifier: 'webhook-execution',
        output: { success: false, workflowId: 'workflow-1', executionId: 'execution-1' },
      },
      {
        name: 'a workflow run whose execution was cancelled',
        taskIdentifier: 'workflow-execution',
        output: { success: false, workflowId: 'workflow-1', executionId: 'execution-1' },
      },
      {
        name: 'a run of another task whose output carries an error',
        taskIdentifier: 'schedule-execution',
        output: { success: false, error: 'boom' },
      },
    ])('leaves $name completed', async ({ taskIdentifier, output }) => {
      mockRetrieve.mockResolvedValueOnce({
        id: 'run_1',
        payload,
        status: 'COMPLETED',
        taskIdentifier,
        output,
        ...runTimes,
      })
      const queue = new TriggerDevJobQueue()

      await expect(queue.getJob('run_1')).resolves.toMatchObject({
        status: 'completed',
        error: undefined,
        output,
      })
    })

    /** A refusal has no run log to point to, so the backend must carry Sim's mark to readers. */
    it('shows readers a refusal Sim wrote as it is', async () => {
      mockRetrieve.mockResolvedValueOnce({
        id: 'run_1',
        payload,
        status: 'COMPLETED',
        taskIdentifier: 'workflow-execution',
        output: buildRecordedJobFailureResult({
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          error: 'Workflow is not deployed',
          writtenBySim: true,
        }),
        ...runTimes,
      })

      const job = await new TriggerDevJobQueue().getJob('run_1')

      expect(job && readableJobError(job)).toBe('Workflow is not deployed')
    })
  })

  /** Trigger.dev can only retrieve its own run ids; anything else fails, and slowly. */
  function retrieveOnlyRunIds() {
    mockRetrieve.mockImplementation(async (id: string) => {
      if (!id.startsWith('run_')) throw new Error(`Retrieved a caller-chosen job id: ${id}`)
      return { id, payload: {}, status: 'QUEUED', taskIdentifier: 'schedule-execution' }
    })
  }

  it('resolves a caller-chosen job id through its tag', async () => {
    retrieveOnlyRunIds()
    mockList.mockReturnValueOnce(createListPage([{ id: 'run_1', tags: ['jobId:schedule_abc'] }]))
    const queue = new TriggerDevJobQueue()

    await expect(queue.getJob('schedule_abc')).resolves.toMatchObject({
      id: 'run_1',
      status: 'pending',
    })
  })

  it('returns null for a caller-chosen job id with no tagged run', async () => {
    retrieveOnlyRunIds()
    mockList.mockReturnValueOnce(createListPage([]))
    const queue = new TriggerDevJobQueue()

    await expect(queue.getJob('schedule_abc')).resolves.toBeNull()
  })

  it('falls back to the tag lookup when a run id is not found', async () => {
    mockRetrieve.mockRejectedValueOnce(new MockApiError(404, 'Not found'))
    mockList.mockReturnValueOnce(createListPage([{ id: 'run_2', tags: ['jobId:run_missing'] }]))
    mockRetrieve.mockResolvedValueOnce({
      id: 'run_2',
      payload: {},
      status: 'EXECUTING',
      taskIdentifier: 'workflow-execution',
    })
    const queue = new TriggerDevJobQueue()

    await expect(queue.getJob('run_missing')).resolves.toMatchObject({
      id: 'run_2',
      status: 'processing',
    })
  })
})

describe('TriggerDevJobQueue cancellation', () => {
  beforeEach(() => {
    mockList.mockReset().mockReturnValue(
      createListPage([
        {
          id: 'run-1',
          tags: ['workflowId:workflow-1', 'executionId:execution-1'],
        },
        {
          id: 'run-2',
          tags: ['workflowId:workflow-1', 'executionId:execution-1'],
        },
      ])
    )
    mockCancel.mockResolvedValue(undefined)
  })

  it('cancels all active runs tagged with the execution ID', async () => {
    const queue = new TriggerDevJobQueue()
    const beforeCancellation = Date.now()

    await expect(
      queue.cancelByExecution(
        { workflowId: 'workflow-1', executionId: 'execution-1' },
        'standalone'
      )
    ).resolves.toBe(2)
    const afterCancellation = Date.now()

    expect(mockList).toHaveBeenCalledWith({
      tag: ['workflowId:workflow-1', 'executionId:execution-1'],
      status: ['PENDING_VERSION', 'DELAYED', 'QUEUED', 'DEQUEUED', 'EXECUTING', 'WAITING'],
      from: expect.any(Date),
      limit: 25,
    })
    const retentionMs = JOB_PENDING_RETENTION_HOURS * 60 * 60 * 1000
    expect(mockList).toHaveBeenCalledTimes(3)
    for (const [params] of mockList.mock.calls) {
      const from = params.from as Date
      expect(from.getTime()).toBeGreaterThanOrEqual(beforeCancellation - retentionMs)
      expect(from.getTime()).toBeLessThanOrEqual(afterCancellation - retentionMs)
      expect(params.limit).toBe(25)
    }
    expect(mockCancel).toHaveBeenCalledTimes(2)
    expect(mockCancel).toHaveBeenCalledWith('run-1')
    expect(mockCancel).toHaveBeenCalledWith('run-2')
    expect(mockRecordCancellationResult).toHaveBeenCalledWith({
      backend: 'trigger_dev',
      result: 'cancelled',
    })
  })

  it('never cancels a workflow-group carrier through standalone execution cancellation', async () => {
    mockList
      .mockReturnValueOnce(
        createListPage([
          {
            id: 'group-carrier',
            tags: ['workflowId:workflow-1', 'executionId:execution-1'],
            taskIdentifier: 'workflow-group-cell',
          },
          {
            id: 'workflow-run',
            tags: ['workflowId:workflow-1', 'executionId:execution-1'],
            taskIdentifier: 'workflow-execution',
          },
        ])
      )
      .mockReturnValueOnce(createListPage([]))
      .mockReturnValueOnce(createListPage([]))
    const queue = new TriggerDevJobQueue()

    await expect(
      queue.cancelByExecution(
        { workflowId: 'workflow-1', executionId: 'execution-1' },
        'standalone'
      )
    ).resolves.toBe(1)

    expect(mockCancel).toHaveBeenCalledOnce()
    expect(mockCancel).toHaveBeenCalledWith('workflow-run')
    expect(mockCancel).not.toHaveBeenCalledWith('group-carrier')
  })

  it('targets only resume jobs in resume cancellation scope', async () => {
    mockList
      .mockReturnValueOnce(
        createListPage([
          {
            id: 'workflow-run',
            tags: ['workflowId:workflow-1', 'executionId:execution-1'],
            taskIdentifier: 'workflow-execution',
          },
          {
            id: 'resume-run',
            tags: ['workflowId:workflow-1', 'executionId:execution-1'],
            taskIdentifier: 'resume-execution',
          },
        ])
      )
      .mockReturnValueOnce(createListPage([]))
      .mockReturnValueOnce(createListPage([]))
    const queue = new TriggerDevJobQueue()

    await expect(
      queue.cancelByExecution({ workflowId: 'workflow-1', executionId: 'execution-1' }, 'resume')
    ).resolves.toBe(1)

    expect(mockCancel).toHaveBeenCalledOnce()
    expect(mockCancel).toHaveBeenCalledWith('resume-run')
  })

  it('attempts later matches and discovery phases before reporting a partial failure', async () => {
    const taggedRuns = Array.from({ length: 12 }, (_, index) => ({
      id: `run-${index}`,
      tags: ['workflowId:workflow-1', 'executionId:execution-1'],
    }))
    mockList
      .mockReturnValueOnce(createListPage(taggedRuns))
      .mockReturnValueOnce(createListPage([]))
      .mockReturnValueOnce(createListPage([]))
    mockCancel.mockImplementation(async (runId: string) => {
      if (runId === 'run-0') throw new Error('provider unavailable')
    })
    const queue = new TriggerDevJobQueue()

    await expect(
      queue.cancelByExecution(
        { workflowId: 'workflow-1', executionId: 'execution-1' },
        'standalone'
      )
    ).rejects.toThrow('provider unavailable')

    expect(mockList).toHaveBeenCalledTimes(3)
    expect(mockCancel).toHaveBeenCalledTimes(12)
    expect(mockCancel).toHaveBeenCalledWith('run-11')
    expect(mockLogger.error).toHaveBeenCalledWith(
      'Failed to cancel trigger.dev runs for execution',
      expect.objectContaining({
        cancelledJobs: 11,
        failureCount: 1,
      })
    )
    expect(mockRecordCancellationResult).toHaveBeenCalledWith({
      backend: 'trigger_dev',
      result: 'error',
    })
  })

  it.each(['receipt', 'retrieve', 'cancel'] as const)(
    'continues every discovery phase after a root %s failure',
    async (failurePhase) => {
      const failure = new Error(`root ${failurePhase} unavailable`)
      const payload = { workflowId: 'workflow-1', executionId: 'execution-1' }
      const cancelled = new Set<string>()
      if (failurePhase === 'receipt') {
        dbChainMockFns.limit.mockRejectedValueOnce(failure)
      } else {
        queueTableRows(idempotencyKey, [{ result: { runId: 'run_root' } }])
      }
      mockRetrieve.mockImplementation(async (id: string) => {
        if (id === 'run_root' && failurePhase === 'retrieve') throw failure
        return { id, taskIdentifier: 'workflow-execution', status: 'QUEUED', payload }
      })
      mockCancel.mockImplementation(async (id: string) => {
        if (id === 'run_root') throw failure
        cancelled.add(id)
      })
      mockList
        .mockReturnValueOnce(
          createListPage([
            { id: 'tagged', tags: ['workflowId:workflow-1', 'executionId:execution-1'] },
          ])
        )
        .mockReturnValueOnce(
          createListPage([{ id: 'legacy-tagged', tags: ['workflowId:workflow-1'] }])
        )
        .mockReturnValueOnce(createListPage([{ id: 'legacy-untagged', tags: [] }]))

      await expect(
        new TriggerDevJobQueue().cancelByExecution(
          {
            ...payload,
            rootJobId: 'workflow-execution:execution-1',
          },
          'standalone'
        )
      ).rejects.toBe(failure)
      expect(cancelled).toEqual(new Set(['tagged', 'legacy-tagged', 'legacy-untagged']))
    }
  )

  it('cancels legacy workflow-tagged runs only after payload verification', async () => {
    mockList.mockReturnValueOnce(createListPage([])).mockReturnValueOnce(
      createListPage([
        {
          id: 'matching-run',
          tags: ['workflowId:workflow-1'],
        },
        {
          id: 'other-run',
          tags: ['workflowId:workflow-1'],
        },
      ])
    )
    mockRetrieve
      .mockResolvedValueOnce({
        payload: { workflowId: 'workflow-1', executionId: 'execution-1' },
      })
      .mockResolvedValueOnce({
        payload: { workflowId: 'workflow-1', executionId: 'execution-2' },
      })
    const queue = new TriggerDevJobQueue()

    await expect(
      queue.cancelByExecution(
        { workflowId: 'workflow-1', executionId: 'execution-1' },
        'standalone'
      )
    ).resolves.toBe(1)

    expect(mockCancel).toHaveBeenCalledOnce()
    expect(mockCancel).toHaveBeenCalledWith('matching-run')
  })

  it('payload-verifies every page of legacy untagged workflow runs', async () => {
    mockList
      .mockReturnValueOnce(createListPage([]))
      .mockReturnValueOnce(createListPage([]))
      .mockReturnValueOnce(
        createPaginatedList([
          [
            { id: 'other-run', tags: [] },
            { id: 'tagged-run', tags: ['workspaceId:workspace-1'] },
          ],
          [{ id: 'matching-resume-run', tags: [] }],
        ])
      )
    mockRetrieve
      .mockResolvedValueOnce({
        payload: { workflowId: 'workflow-1', executionId: 'execution-2' },
      })
      .mockResolvedValueOnce({
        payload: {
          workflowId: 'workflow-1',
          parentExecutionId: 'execution-1',
          resumeExecutionId: 'execution-1',
        },
      })
    const queue = new TriggerDevJobQueue()

    await expect(
      queue.cancelByExecution(
        { workflowId: 'workflow-1', executionId: 'execution-1' },
        'standalone'
      )
    ).resolves.toBe(1)

    expect(mockList).toHaveBeenNthCalledWith(3, {
      taskIdentifier: ['workflow-execution', 'schedule-execution', 'webhook-execution'],
      status: ['PENDING_VERSION', 'DELAYED', 'QUEUED', 'DEQUEUED', 'EXECUTING', 'WAITING'],
      from: expect.any(Date),
      limit: 25,
    })
    expect(mockRetrieve).toHaveBeenCalledTimes(2)
    expect(mockRetrieve).not.toHaveBeenCalledWith('tagged-run')
    expect(mockCancel).toHaveBeenCalledOnce()
    expect(mockCancel).toHaveBeenCalledWith('matching-resume-run')
  })

  it('streams every provider page and cancels runs beyond the former scan cap', async () => {
    const taggedRuns = Array.from({ length: 75 }, (_, index) => ({
      id: `run-${index}`,
      tags: ['workflowId:workflow-1', 'executionId:execution-1'],
    }))
    mockList
      .mockReturnValueOnce(
        createPaginatedList([
          taggedRuns.slice(0, 25),
          taggedRuns.slice(25, 50),
          taggedRuns.slice(50),
        ])
      )
      .mockReturnValueOnce(createListPage([]))
      .mockReturnValueOnce(createListPage([]))
    const queue = new TriggerDevJobQueue()

    await expect(
      queue.cancelByExecution(
        { workflowId: 'workflow-1', executionId: 'execution-1' },
        'standalone'
      )
    ).resolves.toBe(75)

    expect(mockCancel).toHaveBeenCalledTimes(75)
    expect(mockCancel).toHaveBeenCalledWith('run-50')
    expect(mockCancel).toHaveBeenCalledWith('run-74')
    expect(mockLogger.warn).not.toHaveBeenCalled()
  })

  it('limits legacy verification and cancellation concurrency to bounded chunks', async () => {
    const legacyRuns = Array.from({ length: 20 }, (_, index) => ({
      id: `legacy-run-${index}`,
      tags: ['workflowId:workflow-1'],
    }))
    mockList
      .mockReturnValueOnce(createListPage([]))
      .mockReturnValueOnce(createListPage(legacyRuns))
      .mockReturnValueOnce(createListPage([]))

    let activeRetrievals = 0
    let maxActiveRetrievals = 0
    mockRetrieve.mockImplementation(async () => {
      activeRetrievals += 1
      maxActiveRetrievals = Math.max(maxActiveRetrievals, activeRetrievals)
      await Promise.resolve()
      activeRetrievals -= 1
      return { payload: { workflowId: 'workflow-1', executionId: 'execution-1' } }
    })

    let activeCancellations = 0
    let maxActiveCancellations = 0
    mockCancel.mockImplementation(async () => {
      activeCancellations += 1
      maxActiveCancellations = Math.max(maxActiveCancellations, activeCancellations)
      await Promise.resolve()
      activeCancellations -= 1
    })
    const queue = new TriggerDevJobQueue()

    await expect(
      queue.cancelByExecution(
        { workflowId: 'workflow-1', executionId: 'execution-1' },
        'standalone'
      )
    ).resolves.toBe(20)

    expect(maxActiveRetrievals).toBe(10)
    expect(maxActiveCancellations).toBe(10)
  })
})

describe('TriggerDevJobQueue workspace cancellation', () => {
  interface FakeRun {
    id: string
    taskIdentifier: string
    tags: string[]
    status: string
  }

  /** Stands in for Trigger.dev: runs carry the tags enqueue sent, and listing honors its filters. */
  function installFakeTrigger() {
    const runs: FakeRun[] = []
    mockTrigger.mockImplementation(
      async (taskIdentifier: string, _payload?: unknown, options?: unknown) => {
        const run = {
          id: `run-${runs.length}`,
          taskIdentifier,
          tags: (options as { tags?: string[] } | undefined)?.tags ?? [],
          status: 'QUEUED',
        }
        runs.push(run)
        return { id: run.id }
      }
    )
    mockList.mockImplementation((query?: unknown) => {
      const filter = query as { tag: string; taskIdentifier: string[]; status: string[] }
      const matches = runs.filter(
        (run) =>
          run.tags.includes(filter.tag) &&
          filter.taskIdentifier.includes(run.taskIdentifier) &&
          filter.status.includes(run.status)
      )
      return createListPage(matches)
    })
    mockCancel.mockImplementation(async (runId: string) => {
      const run = runs.find((candidate) => candidate.id === runId)
      if (run) run.status = 'CANCELED'
    })
    return runs
  }

  function workspaceRun(workspaceId: string, executionId: string) {
    return {
      metadata: {
        workspaceId,
        correlation: {
          executionId,
          requestId: `request-${executionId}`,
          source: 'workflow' as const,
          workflowId: `workflow-${executionId}`,
        },
      },
    }
  }

  beforeEach(() => {
    mockResolveTriggerRegion.mockResolvedValue('us-east-1')
    mockList.mockReset()
    mockCancel.mockReset()
    mockTrigger.mockReset()
  })

  it('cancels every workflow run enqueued for the workspace and nothing else', async () => {
    const runs = installFakeTrigger()
    const queue = new TriggerDevJobQueue()
    await queue.enqueue('workflow-execution', {}, workspaceRun('removed', 'a'))
    await queue.enqueue('webhook-execution', {}, workspaceRun('removed', 'b'))
    await queue.enqueue('schedule-execution', {}, workspaceRun('removed', 'c'))
    await queue.enqueue('resume-execution', {}, workspaceRun('removed', 'd'))
    await queue.enqueue(
      'workflow-group-cell',
      {},
      {
        ...workspaceRun('removed', 'e'),
        tags: ['tableId:t', 'rowId:r', 'group:g'],
      }
    )
    await queue.enqueue('workflow-execution', {}, workspaceRun('kept', 'f'))
    await queue.enqueue('cleanup-logs', {}, { metadata: { workspaceId: 'removed' } })

    await expect(queue.cancelByWorkspace('removed', { maxRuns: 100 })).resolves.toEqual({
      cancelledJobs: 5,
      complete: true,
    })

    expect(runs.filter((run) => run.status === 'CANCELED').map((run) => run.id)).toEqual([
      'run-0',
      'run-1',
      'run-2',
      'run-3',
      'run-4',
    ])
  })

  it('stops at its run cap and reports the sweep incomplete until a later call finishes it', async () => {
    const runs = installFakeTrigger()
    const queue = new TriggerDevJobQueue()
    for (let index = 0; index < 25; index++) {
      await queue.enqueue('workflow-execution', {}, workspaceRun('removed', `run-${index}`))
    }

    await expect(queue.cancelByWorkspace('removed', { maxRuns: 10 })).resolves.toEqual({
      cancelledJobs: 10,
      complete: false,
    })
    await expect(queue.cancelByWorkspace('removed', { maxRuns: 10 })).resolves.toEqual({
      cancelledJobs: 10,
      complete: false,
    })
    await expect(queue.cancelByWorkspace('removed', { maxRuns: 10 })).resolves.toEqual({
      cancelledJobs: 5,
      complete: true,
    })
    expect(runs.every((run) => run.status === 'CANCELED')).toBe(true)
  })

  it('reports a sweep that reached exactly its cap as complete', async () => {
    installFakeTrigger()
    const queue = new TriggerDevJobQueue()
    for (let index = 0; index < 10; index++) {
      await queue.enqueue('workflow-execution', {}, workspaceRun('removed', `run-${index}`))
    }

    await expect(queue.cancelByWorkspace('removed', { maxRuns: 10 })).resolves.toEqual({
      cancelledJobs: 10,
      complete: true,
    })
  })

  it('cancels the remaining runs before reporting one it could not cancel', async () => {
    const runs = installFakeTrigger()
    const queue = new TriggerDevJobQueue()
    for (let index = 0; index < 12; index++) {
      await queue.enqueue('workflow-execution', {}, workspaceRun('removed', `run-${index}`))
    }
    const cancel = mockCancel.getMockImplementation()
    mockCancel.mockImplementation(async (runId: string) => {
      if (runId === 'run-3') throw new MockApiError(500, { message: 'unavailable' })
      return cancel?.(runId)
    })

    await expect(queue.cancelByWorkspace('removed', { maxRuns: 100 })).rejects.toThrow(
      'unavailable'
    )

    expect(runs.filter((run) => run.status === 'CANCELED')).toHaveLength(11)
  })

  it('cancels at most ten runs at a time', async () => {
    installFakeTrigger()
    const queue = new TriggerDevJobQueue()
    for (let index = 0; index < 35; index++) {
      await queue.enqueue('workflow-execution', {}, workspaceRun('removed', `run-${index}`))
    }
    const cancel = mockCancel.getMockImplementation()
    let active = 0
    let maxActive = 0
    mockCancel.mockImplementation(async (runId: string) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await Promise.resolve()
      active -= 1
      return cancel?.(runId)
    })

    await queue.cancelByWorkspace('removed', { maxRuns: 100 })

    expect(maxActive).toBe(10)
  })

  it('reports a failed listing so the caller retries', async () => {
    mockList.mockImplementation(() => {
      throw new MockApiError(503, { message: 'list unavailable' })
    })
    const queue = new TriggerDevJobQueue()

    await expect(queue.cancelByWorkspace('removed', { maxRuns: 100 })).rejects.toThrow(
      'list unavailable'
    )
  })
})

describe('TriggerDevJobQueue workspace cancellation past refusing runs', () => {
  beforeEach(() => {
    mockList.mockReset()
    mockCancel.mockReset()
  })

  it('reaches later runs when the first ones keep refusing cancellation', async () => {
    const listed = Array.from({ length: 15 }, (_, index) => ({
      id: `run-${index}`,
      tags: ['workspaceId:removed'],
    }))
    mockList.mockImplementation(() => createListPage(listed))
    const refusing = new Set(['run-0', 'run-1', 'run-2'])
    mockCancel.mockImplementation(async (runId: string) => {
      if (refusing.has(runId)) throw new MockApiError(500, { message: 'refused' })
    })
    const queue = new TriggerDevJobQueue()

    await expect(queue.cancelByWorkspace('removed', { maxRuns: 5 })).rejects.toThrow('refused')

    expect(mockCancel).toHaveBeenCalledWith('run-9')
  })
})

describe('TriggerDevJobQueue workspace cancellation of long-lived runs', () => {
  beforeEach(() => {
    mockList.mockReset()
    mockCancel.mockReset().mockResolvedValue(undefined)
  })

  it('searches every active run of the workspace, however long ago it was created', async () => {
    mockList.mockReturnValue(createListPage([{ id: 'run-old', tags: ['workspaceId:removed'] }]))
    const queue = new TriggerDevJobQueue()

    await queue.cancelByWorkspace('removed', { maxRuns: 100 })

    const [filter] = mockList.mock.calls[0] as [Record<string, unknown>]
    expect(filter.from).toBeUndefined()
    expect(filter.period).toBeUndefined()
    expect(filter.to).toBeInstanceOf(Date)
    expect(mockCancel).toHaveBeenCalledWith('run-old')
  })

  it('falls back to the retention window when Trigger.dev refuses the unbounded search', async () => {
    mockList
      .mockImplementationOnce(() => {
        throw new MockApiError(422, { message: 'narrow the time window' })
      })
      .mockReturnValueOnce(createListPage([{ id: 'run-recent', tags: ['workspaceId:removed'] }]))
    const queue = new TriggerDevJobQueue()

    await expect(queue.cancelByWorkspace('removed', { maxRuns: 100 })).resolves.toEqual({
      cancelledJobs: 1,
      complete: true,
    })

    const [fallback] = mockList.mock.calls[1] as [Record<string, unknown>]
    expect(fallback.from).toBeInstanceOf(Date)
    expect(mockCancel).toHaveBeenCalledWith('run-recent')
  })
})
