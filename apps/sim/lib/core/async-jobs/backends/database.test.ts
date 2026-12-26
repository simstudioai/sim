import { asyncJobs } from '@sim/db'
import {
  dbChainMockFns,
  flattenMockConditions,
  queueTableRows,
  resetDbChainMock,
} from '@sim/testing/mocks/database.mock'
import { sleep } from '@sim/utils/helpers'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockRecordCancellationResult } = vi.hoisted(() => ({
  mockRecordCancellationResult: vi.fn(),
}))

vi.mock('@/lib/core/execution-limits/metrics', () => ({
  recordExecutionCancellationBackendResult: mockRecordCancellationResult,
}))

import { DatabaseJobQueue } from '@/lib/core/async-jobs/backends/database'
import { buildRecordedJobFailureResult } from '@/lib/core/async-jobs/recorded-failure'
import { AsyncJobEnqueueError, MAX_JOB_DURATION_SECONDS } from '@/lib/core/async-jobs/types'

const EXISTING_JOB = {
  id: 'workflow:1',
  type: 'workflow-execution',
  payload: { executionId: 'execution-1' },
  status: 'pending',
  createdAt: new Date('2026-07-10T00:00:00.000Z'),
  startedAt: null,
  completedAt: null,
  attempts: 0,
  maxAttempts: 3,
  error: null,
  output: null,
  metadata: {},
}

describe('DatabaseJobQueue enqueue', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('returns the deterministic job ID when verification finds an accepted insert', async () => {
    dbChainMockFns.onConflictDoNothing.mockRejectedValueOnce(new Error('connection lost'))
    dbChainMockFns.limit.mockResolvedValueOnce([EXISTING_JOB])
    const queue = new DatabaseJobQueue()

    await expect(
      queue.enqueue('workflow-execution', { executionId: 'execution-1' }, { jobId: 'workflow:1' })
    ).resolves.toBe('workflow:1')
  })

  it('runs a Slack Search event only once when a later delivery loses the persisted claim', async () => {
    const queue = new DatabaseJobQueue()
    const start = vi.spyOn(queue, 'startJob').mockResolvedValueOnce(true).mockResolvedValue(false)
    const completed = vi.spyOn(queue, 'completeJob').mockResolvedValue(undefined)
    const runner = vi.fn().mockResolvedValue(undefined)
    const options = { jobId: 'slack-search:i1:Ev1', maxAttempts: 1, runner }
    await queue.enqueue('slack-search', { eventId: 'Ev1' }, options)
    await vi.waitFor(() => expect(completed).toHaveBeenCalledOnce(), { interval: 1 })
    await queue.enqueue('slack-search', { eventId: 'Ev1' }, options)
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2), { interval: 1 })
    expect(runner).toHaveBeenCalledOnce()
  })

  it('proves non-acceptance when verification succeeds without finding the job', async () => {
    dbChainMockFns.onConflictDoNothing.mockRejectedValueOnce(new Error('insert rejected'))
    dbChainMockFns.limit.mockResolvedValueOnce([])
    const queue = new DatabaseJobQueue()

    const error = await queue
      .enqueue('workflow-execution', {}, { jobId: 'workflow:1' })
      .catch((cause: unknown) => cause)

    expect(error).toBeInstanceOf(AsyncJobEnqueueError)
    expect(error).toMatchObject({
      acceptance: 'rejected',
      retryable: true,
    })
  })

  it('reports ambiguous acceptance when insert verification also fails', async () => {
    dbChainMockFns.onConflictDoNothing.mockRejectedValueOnce(new Error('connection lost'))
    dbChainMockFns.limit.mockRejectedValueOnce(new Error('database unavailable'))
    const queue = new DatabaseJobQueue()

    const error = await queue
      .enqueue('workflow-execution', {}, { jobId: 'workflow:1' })
      .catch((cause: unknown) => cause)

    expect(error).toBeInstanceOf(AsyncJobEnqueueError)
    expect(error).toMatchObject({
      acceptance: 'unknown',
      retryable: true,
    })
  })

  it.each([1.5, 4, MAX_JOB_DURATION_SECONDS + 1])(
    'rejects invalid maxDurationSeconds %s before inserting',
    async (maxDurationSeconds) => {
      const queue = new DatabaseJobQueue()

      const error = await queue
        .enqueue('workflow-execution', {}, { maxDurationSeconds })
        .catch((cause: unknown) => cause)

      expect(error).toMatchObject({ acceptance: 'rejected', retryable: false })
      expect(dbChainMockFns.insert).not.toHaveBeenCalled()
    }
  )

  it('does not allow caller metadata to impersonate the reserved duration field', async () => {
    const queue = new DatabaseJobQueue()

    await queue.enqueue(
      'workflow-execution',
      {},
      {
        metadata: { maxDurationSeconds: -1 },
      }
    )

    expect(dbChainMockFns.values).toHaveBeenCalledWith(expect.objectContaining({ metadata: {} }))
  })
})

describe('DatabaseJobQueue batchEnqueueAndWait', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('caps overlapping batches sharing a concurrencyKey at the shared limit', async () => {
    const queue = new DatabaseJobQueue()
    let inFlight = 0
    let maxInFlight = 0
    const makeItem = () => ({
      payload: {},
      options: {
        concurrencyKey: 'table-1',
        concurrencyLimit: 2,
        runner: async () => {
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          await sleep(1)
          inFlight -= 1
        },
      },
    })

    await Promise.all([
      queue.batchEnqueueAndWait('workflow-group-cell', [makeItem(), makeItem()]),
      queue.batchEnqueueAndWait('workflow-group-cell', [makeItem(), makeItem()]),
    ])

    expect(maxInFlight).toBe(2)
  })

  it('rejects every invalid duration before starting any runner', async () => {
    const queue = new DatabaseJobQueue()
    const runner = vi.fn()

    await expect(
      queue.batchEnqueueAndWait('workflow-execution', [
        { payload: {}, options: { maxDurationSeconds: 60, runner } },
        { payload: {}, options: { maxDurationSeconds: 1.5, runner } },
      ])
    ).rejects.toMatchObject({ acceptance: 'rejected', retryable: false })

    expect(runner).not.toHaveBeenCalled()
  })

  it('aborts an in-process runner by execution ID', async () => {
    const queue = new DatabaseJobQueue()
    let resolveStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve
    })
    let observedSignal: AbortSignal | undefined

    const batch = queue.batchEnqueueAndWait('workflow-execution', [
      {
        payload: { workflowId: 'workflow-1', executionId: 'execution-1' },
        options: {
          runner: async (_payload, signal) => {
            observedSignal = signal
            resolveStarted?.()
            await new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => resolve(), { once: true })
            })
          },
        },
      },
    ])
    await started
    dbChainMockFns.where.mockResolvedValueOnce({ count: 0 })

    await expect(
      queue.cancelByExecution(
        { workflowId: 'workflow-1', executionId: 'execution-1' },
        'standalone'
      )
    ).resolves.toBe(1)
    await batch

    expect(observedSignal?.aborted).toBe(true)
  })

  it('correlates legacy resume runners through their parent execution ID', async () => {
    const queue = new DatabaseJobQueue()
    let resolveStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve
    })
    let observedSignal: AbortSignal | undefined

    const batch = queue.batchEnqueueAndWait('resume-execution', [
      {
        payload: {
          workflowId: 'workflow-1',
          parentExecutionId: 'parent-execution-1',
          resumeExecutionId: 'resume-attempt-1',
        },
        options: {
          metadata: {
            workflowId: 'workflow-1',
            correlation: {
              executionId: 'resume-attempt-1',
              requestId: 'request-1',
              source: 'workflow',
              workflowId: 'workflow-1',
            },
          },
          runner: async (_payload, signal) => {
            observedSignal = signal
            resolveStarted?.()
            await new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => resolve(), { once: true })
            })
          },
        },
      },
    ])
    await started
    dbChainMockFns.where.mockResolvedValueOnce({ count: 0 })

    await expect(
      queue.cancelByExecution(
        {
          workflowId: 'workflow-1',
          executionId: 'parent-execution-1',
        },
        'resume'
      )
    ).resolves.toBe(1)
    await batch

    expect(observedSignal?.aborted).toBe(true)
  })

  it('does not abort a shared workflow-group carrier through standalone cancellation', async () => {
    const queue = new DatabaseJobQueue()
    let resolveStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve
    })
    let observedSignal: AbortSignal | undefined

    const batch = queue.batchEnqueueAndWait('workflow-group-cell', [
      {
        payload: { workflowId: 'workflow-1', executionId: 'execution-1' },
        options: {
          cancelKey: 'table-1:row-1:group-1',
          runner: async (_payload, signal) => {
            observedSignal = signal
            resolveStarted?.()
            await new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => resolve(), { once: true })
            })
          },
        },
      },
    ])
    await started
    dbChainMockFns.where.mockResolvedValueOnce({ count: 0 })

    await expect(
      queue.cancelByExecution(
        { workflowId: 'workflow-1', executionId: 'execution-1' },
        'standalone'
      )
    ).resolves.toBe(0)
    expect(observedSignal?.aborted).toBe(false)

    expect(queue.cancelByKey('table-1:row-1:group-1')).toBe(true)
    await batch
    expect(observedSignal?.aborted).toBe(true)
  })

  it('does not misclassify an abort rejection as a failed job', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'job-1' }])
    const queue = new DatabaseJobQueue()
    const markJobFailed = vi.spyOn(queue, 'markJobFailed')
    let resolveStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve
    })

    await queue.enqueue(
      'workflow-execution',
      { workflowId: 'workflow-1', executionId: 'execution-1' },
      {
        runner: async (_payload, signal) => {
          resolveStarted?.()
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          })
        },
      }
    )
    await started
    dbChainMockFns.where.mockResolvedValueOnce({ count: 1 })
    await queue.cancelByExecution(
      { workflowId: 'workflow-1', executionId: 'execution-1' },
      'standalone'
    )
    await sleep(1)

    expect(markJobFailed).not.toHaveBeenCalled()
  })
})

describe('DatabaseJobQueue batchEnqueue', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('validates every row before inserting the batch', async () => {
    const queue = new DatabaseJobQueue()

    await expect(
      queue.batchEnqueue('workflow-execution', [
        { payload: {}, options: { maxDurationSeconds: 60 } },
        { payload: {}, options: { maxDurationSeconds: 1.5 } },
      ])
    ).rejects.toMatchObject({ acceptance: 'rejected', retryable: false })

    expect(dbChainMockFns.insert).not.toHaveBeenCalled()
  })
})

describe('DatabaseJobQueue inline claims', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('does not execute the runner when the pending start claim is lost', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([])
    const queue = new DatabaseJobQueue()
    const startJob = vi.spyOn(queue, 'startJob')
    const runner = vi.fn()

    await queue.enqueue(
      'workflow-execution',
      { workflowId: 'workflow-1', executionId: 'execution-1' },
      { runner }
    )

    await vi.waitFor(() => expect(startJob).toHaveBeenCalledOnce())
    await startJob.mock.results[0]?.value
    expect(runner).not.toHaveBeenCalled()
  })

  it('marks an inline resume timeout as a failed job', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'resume-job-1' }])
    const queue = new DatabaseJobQueue()
    const timeoutError = Object.assign(new Error('Execution timed out after 5 minutes'), {
      name: 'TimeoutError',
    })

    await queue.enqueue(
      'resume-execution',
      { workflowId: 'workflow-1', parentExecutionId: 'execution-1' },
      {
        runner: async () => {
          throw timeoutError
        },
      }
    )

    await vi.waitFor(() =>
      expect(dbChainMockFns.set).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'failed',
          error: 'Execution timed out after 5 minutes',
          completedAt: expect.any(Date),
        })
      )
    )
  })

  it('does not execute after cancellation wins while the start claim is pending', async () => {
    const queue = new DatabaseJobQueue()
    let resolveClaim: ((claimed: boolean) => void) | undefined
    const claimPending = new Promise<boolean>((resolve) => {
      resolveClaim = resolve
    })
    const startJob = vi.spyOn(queue, 'startJob').mockReturnValue(claimPending)
    const runner = vi.fn()

    await queue.enqueue(
      'webhook-execution',
      { workflowId: 'workflow-1', executionId: 'execution-1' },
      { runner }
    )
    await vi.waitFor(() => expect(startJob).toHaveBeenCalledOnce())
    dbChainMockFns.where.mockResolvedValueOnce({ count: 1 })

    await queue.cancelByExecution(
      { workflowId: 'workflow-1', executionId: 'execution-1' },
      'standalone'
    )
    resolveClaim?.(true)
    await claimPending
    await sleep(1)

    expect(runner).not.toHaveBeenCalled()
  })
})

describe('DatabaseJobQueue cancellation', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('marks active database jobs as cancelled by execution ID', async () => {
    dbChainMockFns.where.mockResolvedValueOnce({ count: 1 })
    const queue = new DatabaseJobQueue()

    await expect(
      queue.cancelByExecution(
        { workflowId: 'workflow-1', executionId: 'execution-1' },
        'standalone'
      )
    ).resolves.toBe(1)

    expect(dbChainMockFns.set).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'cancelled',
        completedAt: expect.any(Date),
        error: 'Cancelled',
      })
    )
    expect(dbChainMockFns.returning).not.toHaveBeenCalled()
    expect(mockRecordCancellationResult).toHaveBeenCalledWith({
      backend: 'database',
      result: 'cancelled',
    })
  })
})

describe('DatabaseJobQueue a workflow job that completed with a recorded failure', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  const settledJob = {
    ...EXISTING_JOB,
    startedAt: new Date('2026-07-10T00:00:01.000Z'),
    completedAt: new Date('2026-07-10T00:00:04.000Z'),
    attempts: 1,
  }

  it('reads exactly as the row markJobFailed wrote before the runner stopped throwing', async () => {
    dbChainMockFns.limit.mockResolvedValueOnce([
      { ...settledJob, status: 'failed', error: 'No start block found', output: null },
    ])
    dbChainMockFns.limit.mockResolvedValueOnce([
      {
        ...settledJob,
        status: 'completed',
        error: null,
        output: buildRecordedJobFailureResult({
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          error: 'No start block found',
        }),
      },
    ])
    const queue = new DatabaseJobQueue()

    const failedJob = await queue.getJob('workflow:1')
    const recordedFailure = await queue.getJob('workflow:1')

    expect(failedJob).toMatchObject({ status: 'failed', error: 'No start block found' })
    /** Plus whether Sim wrote the error, which a thrown error has nowhere to carry. */
    expect(recordedFailure).toStrictEqual({ ...failedJob, errorWrittenBySim: false })
  })

  it('leaves a completed webhook job that reported an unsuccessful execution completed', async () => {
    const output = { success: false, workflowId: 'workflow-1', executionId: 'execution-1' }
    dbChainMockFns.limit.mockResolvedValueOnce([
      { ...settledJob, type: 'webhook-execution', status: 'completed', output },
    ])
    const queue = new DatabaseJobQueue()

    await expect(queue.getJob('workflow:1')).resolves.toMatchObject({
      status: 'completed',
      error: undefined,
      output,
    })
  })
})

describe('DatabaseJobQueue workspace cancellation', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('cancels only workflow job types, so the workspace’s other jobs keep running', async () => {
    await new DatabaseJobQueue().cancelByWorkspace('workspace-1', { maxRuns: 1000 })

    const typeFilter = flattenMockConditions(dbChainMockFns.where.mock.calls[0][0]).find(
      (node) => node.type === 'inArray' && node.column === asyncJobs.type
    )
    expect(typeFilter?.values).toEqual([
      'workflow-execution',
      'schedule-execution',
      'webhook-execution',
      'resume-execution',
      'workflow-group-cell',
    ])
  })

  const ids = (count: number, offset = 0) =>
    Array.from({ length: count }, (_, index) => ({ id: `job-${offset + index}` }))

  it('keeps cancelling in batches until a short batch shows none are left', async () => {
    dbChainMockFns.returning
      .mockResolvedValueOnce(ids(100))
      .mockResolvedValueOnce(ids(100, 100))
      .mockResolvedValueOnce(ids(30, 200))

    await expect(
      new DatabaseJobQueue().cancelByWorkspace('workspace-1', { maxRuns: 1000 })
    ).resolves.toEqual({ cancelledJobs: 230, complete: true })
  })

  it('reports a short batch incomplete while matching jobs remain', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce(ids(99))
    queueTableRows(asyncJobs, [{ id: 'job-100' }])

    await expect(
      new DatabaseJobQueue().cancelByWorkspace('workspace-1', { maxRuns: 1000 })
    ).resolves.toEqual({ cancelledJobs: 99, complete: false })
  })

  it('stops at its run cap and reports the sweep incomplete', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce(ids(100)).mockResolvedValueOnce(ids(50, 100))

    await expect(
      new DatabaseJobQueue().cancelByWorkspace('workspace-1', { maxRuns: 150 })
    ).resolves.toEqual({ cancelledJobs: 150, complete: false })
    expect(dbChainMockFns.returning).toHaveBeenCalledTimes(2)
  })

  it('cancels nothing once its caller’s time is up', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      new DatabaseJobQueue().cancelByWorkspace('workspace-1', {
        maxRuns: 1000,
        signal: controller.signal,
      })
    ).resolves.toEqual({ cancelledJobs: 0, complete: false })
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })
})
