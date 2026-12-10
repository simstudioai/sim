/**
 * @vitest-environment jsdom
 */

import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { terminalConsoleMockFns } from '@sim/testing/mocks/terminal-console.mock'
import {
  resetWorkflowRegistryMockState,
  workflowRegistryStoreMock,
  workflowRegistryStoreMockFns,
} from '@sim/testing/mocks/workflow-registry-store.mock'
import { sleep } from '@sim/utils/helpers'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { getWorkflowExecutionContract } from '@/lib/api/contracts/workflows'
import type { WorkflowExecutionOptions } from '@/app/workspace/[workspaceId]/w/[workflowId]/utils/workflow-execution'
import { useExecutionStore } from '@/stores/execution/store'

const {
  executeWorkflowWithFullLogging,
  isReconnectStreamOpen,
  MockExecutionStreamHttpError,
  MockSSEEventHandlerError,
  MockSSEStreamInterruptedError,
} = vi.hoisted(() => ({
  executeWorkflowWithFullLogging: vi.fn(),
  isReconnectStreamOpen: vi.fn(() => false),
  MockExecutionStreamHttpError: class ExecutionStreamHttpError extends Error {
    constructor(
      message: string,
      public readonly httpStatus: number,
      public readonly code?: string
    ) {
      super(message)
      this.name = 'ExecutionStreamHttpError'
    }
  },
  MockSSEEventHandlerError: class SSEEventHandlerError extends Error {
    executionId?: string

    constructor(message: string, executionId?: string) {
      super(message)
      this.name = 'SSEEventHandlerError'
      this.executionId = executionId
    }
  },
  MockSSEStreamInterruptedError: class SSEStreamInterruptedError extends Error {
    executionId?: string

    constructor(message: string, executionId?: string) {
      super(message)
      this.name = 'SSEStreamInterruptedError'
      this.executionId = executionId
    }
  },
}))

const setIsExecuting = vi.fn()
const setActiveBlocks = vi.fn()
const setCurrentExecutionId = vi.fn()
const getCurrentExecutionId = vi.fn()
const getWorkflowExecution = vi.fn(() => ({ isExecuting: false }))

// Neutralize the confirm-retry backoff so exhaustion tests stay fast.
vi.mock('@sim/utils/retry', () => ({
  backoffWithJitter: () => 0,
}))
vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

vi.mock('@/app/workspace/[workspaceId]/w/[workflowId]/utils/workflow-execution', () => ({
  executeWorkflowWithFullLogging,
}))

/** The abort signal the run tool wires into every client-side execution. */
function requireAbortSignal(options: WorkflowExecutionOptions): AbortSignal {
  if (!options.abortSignal) throw new Error('run tool did not pass an abort signal')
  return options.abortSignal
}

/**
 * Rejects with an `AbortError` once the run's signal aborts — at once when it already has,
 * as the real executor's `fetch` does. A stop can land before the executor is called, while
 * it is still loading.
 */
function rejectOnAbort(options: WorkflowExecutionOptions, reject: (reason: unknown) => void): void {
  const signal = requireAbortSignal(options)
  const abort = () => reject(new DOMException('Aborted', 'AbortError'))
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
}

/** Waits for the run tool to launch its client execution and returns the execution id. */
async function launchedExecutionId(): Promise<string> {
  await vi.waitFor(() => expect(executeWorkflowWithFullLogging).toHaveBeenCalled())
  return executeWorkflowWithFullLogging.mock.calls[0][0].executionId
}

vi.mock('@/hooks/use-execution-stream', () => ({
  ExecutionStreamHttpError: MockExecutionStreamHttpError,
  isExecutionStreamHttpError: (error: unknown) => error instanceof MockExecutionStreamHttpError,
  isReconnectStreamOpen,
  SSEEventHandlerError: MockSSEEventHandlerError,
  SSEStreamInterruptedError: MockSSEStreamInterruptedError,
}))

vi.mock('@/stores/workflows/registry/store', () => workflowRegistryStoreMock)

import {
  bindRunToolToExecution,
  executeRunToolOnClient,
  isRunToolActiveForId,
  isRunToolActiveForWorkflow,
  stopRunToolExecutions,
  stopRunToolForExecution,
  subscribeToRunToolRelease,
} from './run-tool-execution'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson
const {
  mockClearExecutionPointer: clearExecutionPointer,
  mockGetWorkflowEntries: getWorkflowEntries,
  mockLoadExecutionPointer: loadExecutionPointer,
  mockSaveExecutionPointer: saveExecutionPointer,
} = terminalConsoleMockFns
const setActiveWorkflow = workflowRegistryStoreMockFns.mockSetActiveWorkflow
resetWorkflowRegistryMockState({ activeWorkflowId: 'wf-1' })
vi.mocked(useExecutionStore.getState).mockReturnValue({
  getCurrentExecutionId,
  getWorkflowExecution,
  setActiveBlocks,
  setIsExecuting,
  setCurrentExecutionId,
} as unknown as ReturnType<typeof useExecutionStore.getState>)

describe('run tool execution cancellation', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    const executionIds = new Map<string, string | null>()
    getCurrentExecutionId.mockImplementation(
      (workflowId: string) => executionIds.get(workflowId) ?? null
    )
    setCurrentExecutionId.mockImplementation((workflowId: string, executionId: string | null) => {
      executionIds.set(workflowId, executionId)
    })
    mockRequestJson.mockResolvedValue({ success: true })
    getWorkflowEntries.mockReturnValue([])
    loadExecutionPointer.mockResolvedValue(null)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
  })

  it('reports a typed busy reason before launching into an already-running workflow', async () => {
    getWorkflowExecution.mockReturnValueOnce({ isExecuting: true })
    await executeRunToolOnClient('busy-tool', 'run_workflow', { workflowId: 'wf-1' })
    expect(executeWorkflowWithFullLogging).not.toHaveBeenCalled()
    const [url, options] = vi.mocked(fetch).mock.calls[0]!
    expect(url).toBe('/api/copilot/confirm')
    expect(JSON.parse(String(options?.body))).toMatchObject({
      toolCallId: 'busy-tool',
      status: 'error',
      data: { code: 'WORKFLOW_EXECUTION_BUSY' },
    })
  })

  it('owns the workflow for exactly as long as the client run is in flight', async () => {
    executeWorkflowWithFullLogging.mockImplementationOnce(
      async (options: WorkflowExecutionOptions) => {
        await new Promise((_, reject) => rejectOnAbort(options, reject))
      }
    )
    let ownedWhenPointerSaved: boolean | undefined
    saveExecutionPointer.mockImplementationOnce(() => {
      ownedWhenPointerSaved = isRunToolActiveForWorkflow('wf-1')
    })
    expect(isRunToolActiveForWorkflow('wf-1')).toBe(false)

    executeRunToolOnClient('tool-1', 'run_workflow', { workflowId: 'wf-1' })
    await Promise.resolve()
    const ownedWhileInFlight = isRunToolActiveForWorkflow('wf-1')
    const otherWorkflowOwnedWhileInFlight = isRunToolActiveForWorkflow('wf-2')

    stopRunToolExecutions(new Set(['tool-1']))
    await vi.waitFor(() => expect(clearExecutionPointer).toHaveBeenCalledWith('wf-1'))

    expect(ownedWhenPointerSaved).toBe(true)
    expect(ownedWhileInFlight).toBe(true)
    expect(otherWorkflowOwnedWhileInFlight).toBe(false)
    expect(saveExecutionPointer).toHaveBeenCalledWith(
      expect.objectContaining({ workflowId: 'wf-1', lastEventId: 0 })
    )
    await vi.waitFor(() => expect(isRunToolActiveForWorkflow('wf-1')).toBe(false))
  })

  it.each([
    ['handler', new MockSSEEventHandlerError('Block handler failed on event 7', 'exec-1')],
    ['transport', new MockSSEStreamInterruptedError('Execution stream interrupted', 'exec-1')],
  ])(
    'releases a run whose stream was cut by a %s failure only after giving up ownership',
    async (kind, interruption) => {
      // A dropped run keeps its workflow until it settles, so each case gets its own.
      const workflowId = `wf-stream-${kind}`
      const ownedAtRelease: boolean[] = []
      const listener = vi.fn((releasedWorkflowId: string) => {
        ownedAtRelease.push(isRunToolActiveForWorkflow(releasedWorkflowId))
      })
      const unsubscribe = subscribeToRunToolRelease(listener)
      executeWorkflowWithFullLogging.mockRejectedValueOnce(interruption)

      try {
        executeRunToolOnClient('tool-1', 'run_workflow', { workflowId })
        await vi.waitFor(() => expect(listener).toHaveBeenCalledWith(workflowId))

        expect(listener).toHaveBeenCalledTimes(1)
        expect(ownedAtRelease).toEqual([false])
        expect(setIsExecuting).toHaveBeenCalledWith(workflowId, false)
        expect(setCurrentExecutionId).toHaveBeenCalledWith(workflowId, null)
        expect(setIsExecuting.mock.invocationCallOrder.at(-1)).toBeLessThan(
          listener.mock.invocationCallOrder[0]
        )
        expect(clearExecutionPointer).not.toHaveBeenCalled()
        expect(fetch).toHaveBeenCalledWith(
          '/api/copilot/confirm',
          expect.objectContaining({
            body: expect.stringContaining('"status":"background"'),
          })
        )
        expect(vi.mocked(fetch).mock.calls[0][1]?.body).toContain('"executionId":"exec-1"')
      } finally {
        unsubscribe()
      }
    }
  )

  it('does not release a run it observed to completion, even when the report fails', async () => {
    const listener = vi.fn()
    const unsubscribe = subscribeToRunToolRelease(listener)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    executeWorkflowWithFullLogging.mockResolvedValueOnce({ success: true })

    try {
      executeRunToolOnClient('tool-1', 'run_workflow', { workflowId: 'wf-1' })
      await vi.waitFor(() => expect(isRunToolActiveForWorkflow('wf-1')).toBe(false))

      expect(listener).not.toHaveBeenCalled()
      expect(clearExecutionPointer).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('leaves a paused run for Sim to report, and a reload neither re-sends nor restarts it', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    executeWorkflowWithFullLogging.mockResolvedValueOnce({
      success: true,
      status: 'paused',
      output: {},
      logs: [],
    })

    executeRunToolOnClient('tool-paused', 'run_workflow', { workflowId: 'wf-1' })
    await vi.waitFor(() => expect(isRunToolActiveForWorkflow('wf-1')).toBe(false))

    expect(fetchMock).not.toHaveBeenCalled()
    expect(clearExecutionPointer).toHaveBeenCalledWith('wf-1')
    await expect(bindRunToolToExecution('tool-paused', 'wf-1')).resolves.toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('cancels and reports the owned execution even when its workflow has a newer UI pointer', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    let finish: (value: { success: boolean }) => void = () => {}
    executeWorkflowWithFullLogging.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    executeRunToolOnClient('tool-override', 'run_workflow', { workflowId: 'wf-1' })
    const executionId = await launchedExecutionId()
    expect(stopRunToolForExecution('wf-1', 'newer-manual-execution')).toBe(false)
    expect(mockRequestJson).not.toHaveBeenCalled()
    getCurrentExecutionId.mockReturnValue('newer-manual-execution')
    setCurrentExecutionId.mockClear()
    setIsExecuting.mockClear()
    expect(stopRunToolForExecution('wf-1', executionId)).toBe(true)

    expect(mockRequestJson).toHaveBeenCalledWith(expect.anything(), {
      params: { id: 'wf-1', executionId },
    })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/copilot/confirm',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"toolCallId":"tool-override"'),
      })
    )
    expect(fetchMock.mock.calls[0][1]?.body).toContain(`"executionId":"${executionId}"`)
    expect(setCurrentExecutionId).not.toHaveBeenCalled()
    expect(setIsExecuting).not.toHaveBeenCalled()
    finish({ success: true })
    await vi.waitFor(() => expect(isRunToolActiveForId('tool-override')).toBe(false))
    expect(setCurrentExecutionId).not.toHaveBeenCalled()
    expect(clearExecutionPointer).not.toHaveBeenCalled()
  })

  it('prefers workflow_input, forwards triggerBlockId, and respects useDeployedState', async () => {
    executeWorkflowWithFullLogging.mockResolvedValueOnce({
      success: true,
      output: { token: 'raw-secret-output' },
      logs: [{ output: 'raw-secret-log' }],
    })

    executeRunToolOnClient('tool-2', 'run_workflow', {
      workflowId: 'wf-1',
      workflow_input: { prompt: 'preferred' },
      input: { prompt: 'fallback' },
      triggerBlockId: 'trigger-1',
      useDeployedState: true,
    })

    await launchedExecutionId()
    expect(executeWorkflowWithFullLogging).toHaveBeenCalledWith(
      expect.objectContaining({
        workflowId: 'wf-1',
        workflowInput: { prompt: 'preferred' },
        overrideTriggerType: 'copilot',
        triggerBlockId: 'trigger-1',
        useDraftState: false,
      })
    )
    const executionId = await launchedExecutionId()
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/api/copilot/confirm',
        expect.objectContaining({
          body: expect.stringContaining(`"executionId":"${executionId}"`),
        })
      )
    })
    expect(vi.mocked(fetch).mock.calls[0][1]?.body).not.toContain('raw-secret')
  })

  it.each(['success', 'error', 'background'] as const)(
    'keeps %s reporting and cleanup bound to the owned execution after the UI moves on',
    async (outcome) => {
      let finish: (value: { success: boolean }) => void = () => {}
      let fail: (error: Error) => void = () => {}
      executeWorkflowWithFullLogging.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = resolve
            fail = reject
          })
      )
      const toolCallId = `owned-${outcome}`
      executeRunToolOnClient(toolCallId, 'run_workflow', { workflowId: `wf-owned-${outcome}` })
      const executionId = await launchedExecutionId()
      getCurrentExecutionId.mockReturnValue('new-manual-execution')
      setCurrentExecutionId.mockClear()
      setIsExecuting.mockClear()

      if (outcome === 'background')
        fail(new MockSSEStreamInterruptedError('Disconnected', executionId))
      else finish({ success: outcome === 'success' })
      await vi.waitFor(() => expect(isRunToolActiveForId(toolCallId)).toBe(false))
      expect(fetch).toHaveBeenCalledWith(
        '/api/copilot/confirm',
        expect.objectContaining({
          body: expect.stringContaining(`"executionId":"${executionId}"`),
        })
      )
      expect(setCurrentExecutionId).not.toHaveBeenCalled()
      expect(setIsExecuting).not.toHaveBeenCalled()
      expect(clearExecutionPointer).not.toHaveBeenCalled()
    }
  )

  it('queues run_workflow asynchronously and reports the execution as background', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 202,
        json: vi.fn().mockResolvedValue({
          success: true,
          async: true,
          executionId: 'exec-async',
        }),
      })
      .mockResolvedValueOnce({ ok: true })
    vi.stubGlobal('fetch', fetchMock)

    executeRunToolOnClient('tool-async', 'run_workflow', {
      workflowId: 'wf-1',
      workflow_input: { prompt: 'long-running task' },
      triggerBlockId: 'trigger-async',
      async: true,
    })

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    expect(executeWorkflowWithFullLogging).not.toHaveBeenCalled()
    expect(setIsExecuting).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls[0][0]).toBe('/api/workflows/wf-1/execute')
    expect(fetchMock.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Execution-Mode': 'async',
        },
      })
    )
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({
      input: { prompt: 'long-running task' },
      triggerType: 'copilot',
      triggerBlockId: 'trigger-async',
      isClientSession: true,
      copilotToolCallId: 'tool-async',
    })
    expect(fetchMock.mock.calls[1][0]).toBe('/api/copilot/confirm')
    expect(fetchMock.mock.calls[1][1]?.body).toContain('"status":"background"')
    expect(fetchMock.mock.calls[1][1]?.body).toContain('"executionId":"exec-async"')
    // An async run has no reconnectable stream, so it must never leave the
    // terminal a pointer that a reconnect would 404 against.
    expect(saveExecutionPointer).not.toHaveBeenCalled()
    expect(clearExecutionPointer).not.toHaveBeenCalled()
    expect(window.sessionStorage.getItem('sim:copilot:run-tool-completion:tool-async')).toBeNull()
  })

  it('recovers a queued async launch by re-reporting it without enqueueing again', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 202,
        json: vi.fn().mockResolvedValue({ executionId: 'exec-recover-async' }),
      })
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)

    executeRunToolOnClient('tool-recover-async', 'run_workflow', {
      workflowId: 'wf-1',
      async: true,
    })

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(6))
    await vi.waitFor(() => expect(isRunToolActiveForId('tool-recover-async')).toBe(false))
    expect(saveExecutionPointer).not.toHaveBeenCalled()
    expect(
      window.sessionStorage.getItem('sim:copilot:run-tool-completion:tool-recover-async')
    ).toContain('"executionId":"exec-recover-async"')

    await expect(bindRunToolToExecution('tool-recover-async', 'wf-1')).resolves.toBe(true)

    expect(fetchMock).toHaveBeenCalledTimes(7)
    expect(fetchMock.mock.calls[6][0]).toBe('/api/copilot/confirm')
    expect(fetchMock.mock.calls[6][1]?.body).toContain('"status":"background"')
    expect(fetchMock.mock.calls[6][1]?.body).toContain('"executionId":"exec-recover-async"')
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/workflows/wf-1/execute')
    ).toHaveLength(1)
    expect(clearExecutionPointer).not.toHaveBeenCalled()
    expect(
      window.sessionStorage.getItem('sim:copilot:run-tool-completion:tool-recover-async')
    ).toBeNull()
  })

  it('cleans up the terminal pointer an earlier client left for an async launch', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    loadExecutionPointer.mockResolvedValueOnce({
      workflowId: 'wf-1',
      executionId: 'exec-legacy-async',
      lastEventId: 0,
    })
    window.sessionStorage.setItem(
      'sim:copilot:run-tool-completion:tool-legacy-async',
      JSON.stringify({
        status: 'background',
        executionId: 'exec-legacy-async',
        clearExecutionPointerAfterReport: true,
      })
    )

    await expect(bindRunToolToExecution('tool-legacy-async', 'wf-1')).resolves.toBe(true)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1]?.body).toContain('"status":"background"')
    expect(fetchMock.mock.calls[0][1]?.body).toContain('"executionId":"exec-legacy-async"')
    expect(clearExecutionPointer).toHaveBeenCalledWith('wf-1')
  })

  it('reports a stale deployment as an async tool failure without queueing completion', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: vi.fn().mockResolvedValue({
          error: 'Async execution requires the current workflow to match its deployed version',
          code: 'ASYNC_WORKFLOW_DEPLOYMENT_STALE',
        }),
      })
      .mockResolvedValueOnce({ ok: true })
    vi.stubGlobal('fetch', fetchMock)

    executeRunToolOnClient('tool-stale', 'run_workflow', {
      workflowId: 'wf-1',
      async: true,
    })

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    expect(fetchMock.mock.calls[1][0]).toBe('/api/copilot/confirm')
    expect(fetchMock.mock.calls[1][1]?.body).toContain('"status":"error"')
    expect(fetchMock.mock.calls[1][1]?.body).toContain(
      'Async execution requires the current workflow to match its deployed version'
    )
    expect(fetchMock.mock.calls[1][1]?.body).toContain('"code":"ASYNC_WORKFLOW_DEPLOYMENT_STALE"')
    expect(fetchMock.mock.calls[1][1]?.body).not.toContain('"status":"background"')
  })

  it('reports the workflow execution id with terminal error results', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    executeWorkflowWithFullLogging.mockResolvedValueOnce({
      success: false,
      output: {},
      error: 'workflow failed',
      logs: [],
    })

    executeRunToolOnClient('tool-error', 'run_workflow', { workflowId: 'wf-1' })

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/copilot/confirm',
        expect.objectContaining({
          body: expect.stringContaining('"status":"error"'),
        })
      )
    })
    const executionId = await launchedExecutionId()
    expect(fetchMock.mock.calls[0][1]?.body).toContain(`"executionId":"${executionId}"`)
    expect(fetchMock.mock.calls[0][1]?.body).not.toContain('workflow failed')
  })

  it('treats a tab-local execution pointer as handled in background', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    loadExecutionPointer.mockResolvedValueOnce({
      workflowId: 'wf-1',
      executionId: 'exec-existing',
      lastEventId: 7,
    })

    await expect(bindRunToolToExecution('tool-3', 'wf-1')).resolves.toBe(true)

    expect(setActiveWorkflow).not.toHaveBeenCalled()
    expect(setIsExecuting).not.toHaveBeenCalled()
    expect(setCurrentExecutionId).not.toHaveBeenCalled()
    expect(saveExecutionPointer).not.toHaveBeenCalled()
    expect(executeWorkflowWithFullLogging).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/copilot/confirm',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"status":"background"'),
      })
    )
    expect(fetchMock.mock.calls[0][1]?.body).toContain('"executionId":"exec-existing"')
  })

  it('strips raw payloads from legacy pending completion recovery', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    loadExecutionPointer.mockResolvedValueOnce({
      workflowId: 'wf-1',
      executionId: 'exec-existing',
      lastEventId: 7,
    })
    window.sessionStorage.setItem(
      'sim:copilot:run-tool-completion:tool-recovered',
      JSON.stringify({
        status: 'success',
        message: 'legacy raw-secret-error',
        data: { output: 'legacy raw-secret-output', logs: ['legacy raw-secret-log'] },
        executionId: 'exec-existing',
      })
    )

    await expect(bindRunToolToExecution('tool-recovered', 'wf-1')).resolves.toBe(true)

    const body = fetchMock.mock.calls[0][1]?.body
    expect(body).toContain('"status":"success"')
    expect(body).toContain('"executionId":"exec-existing"')
    expect(body).not.toContain('raw-secret')
  })

  it('does not recover from shared console rows without a tab-local pointer', async () => {
    loadExecutionPointer.mockResolvedValueOnce(null)
    getWorkflowEntries.mockReturnValueOnce([
      {
        workflowId: 'wf-1',
        blockId: 'block-1',
        blockType: 'agent',
        executionId: 'exec-shared',
        isRunning: true,
        startedAt: new Date().toISOString(),
      },
    ])

    await expect(bindRunToolToExecution('tool-4', 'wf-1')).resolves.toBe(false)

    expect(setActiveWorkflow).not.toHaveBeenCalled()
    expect(setIsExecuting).not.toHaveBeenCalled()
    expect(setCurrentExecutionId).not.toHaveBeenCalled()
    expect(saveExecutionPointer).not.toHaveBeenCalled()
  })

  it('reports the real failure reason so the agent can correct its arguments', async () => {
    // A generic "Workflow execution failed." told the model nothing, so it could
    // not fix a rejected binding or an undeployed workflow on retry.
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    executeWorkflowWithFullLogging.mockRejectedValueOnce(
      new MockExecutionStreamHttpError(
        'This Copilot workflow tool call is bound to a different workflow',
        403,
        'COPILOT_WORKFLOW_TOOL_BINDING_WORKFLOW_MISMATCH'
      )
    )

    executeRunToolOnClient('tool-binding-rejected', 'run_workflow', { workflowId: 'wf-1' })

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/copilot/confirm',
        expect.objectContaining({
          body: expect.stringContaining('COPILOT_WORKFLOW_TOOL_BINDING_WORKFLOW_MISMATCH'),
        })
      )
    })
    const confirmBody = JSON.parse(
      fetchMock.mock.calls.find(([url]) => url === '/api/copilot/confirm')?.[1]?.body as string
    )
    expect(confirmBody.message).toBe(
      'This Copilot workflow tool call is bound to a different workflow'
    )
    expect(confirmBody.status).toBe('error')
  })

  it('drops a duplicate async launch without confirming or surfacing an error', async () => {
    // The server fallback (or another tab) already claimed this tool call.
    // Reporting an error here would overwrite a run that is in flight.
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: vi.fn().mockResolvedValue({
        error: 'Copilot workflow tool is already bound to another execution',
        code: 'COPILOT_WORKFLOW_EXECUTION_CONFLICT',
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    executeRunToolOnClient('tool-async-duplicate', 'run_workflow', {
      workflowId: 'wf-1',
      async: true,
    })

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    // Only the execute attempt — never a /api/copilot/confirm report.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/workflows/wf-1/execute')
    expect(saveExecutionPointer).not.toHaveBeenCalled()
  })

  it('drops a duplicate client runner without confirming or surfacing an error', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    executeWorkflowWithFullLogging.mockRejectedValueOnce(
      new MockExecutionStreamHttpError(
        'Copilot workflow execution is already owned by another client',
        409,
        'COPILOT_WORKFLOW_EXECUTION_CONFLICT'
      )
    )

    executeRunToolOnClient('tool-duplicate', 'run_workflow', { workflowId: 'wf-1' })

    await vi.waitFor(() => {
      expect(clearExecutionPointer).toHaveBeenCalledWith('wf-1')
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(setIsExecuting).toHaveBeenCalledWith('wf-1', false)
  })

  describe('same-workflow calls issued while an agent run is in flight', () => {
    /** Holds every client execution open until the test settles it by tool call id. */
    function holdExecutions() {
      const settle = new Map<string, (result: { success: boolean }) => void>()
      onTestFinished(() => {
        executeWorkflowWithFullLogging.mockReset()
      })
      executeWorkflowWithFullLogging.mockImplementation(
        (options: WorkflowExecutionOptions) =>
          new Promise((resolve, reject) => {
            settle.set(String(options.copilotToolCallId), resolve)
            rejectOnAbort(options, reject)
          })
      )
      const launchedToolCallIds = () =>
        executeWorkflowWithFullLogging.mock.calls.map(
          ([options]: [WorkflowExecutionOptions]) => options.copilotToolCallId
        )
      const finish = (toolCallId: string) => {
        const resolve = settle.get(toolCallId)
        if (!resolve) throw new Error(`${toolCallId} was never launched`)
        resolve({ success: true })
      }
      return { finish, launchedToolCallIds }
    }

    function confirmBodies(): Array<Record<string, unknown>> {
      return vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => url === '/api/copilot/confirm')
        .map(([, init]) => JSON.parse(String(init?.body)))
    }

    function confirmStatuses(): Array<[unknown, unknown]> {
      return confirmBodies().map((body) => [body.toolCallId, body.status])
    }

    function statusFetches(): number {
      return mockRequestJson.mock.calls.filter(
        ([contract]) => contract === getWorkflowExecutionContract
      ).length
    }

    async function drain(workflowId = 'wf-1') {
      await vi.waitFor(() => expect(isRunToolActiveForWorkflow(workflowId)).toBe(false))
    }

    /** Makes the next launched run lose its stream while the server keeps running it. */
    function interruptFirstRun(executionId: string) {
      let serverStatus = 'running'
      mockRequestJson.mockImplementation(async (contract: unknown) =>
        contract === getWorkflowExecutionContract ? { status: serverStatus } : { success: true }
      )
      executeWorkflowWithFullLogging.mockRejectedValueOnce(
        new MockSSEStreamInterruptedError('Execution stream interrupted', executionId)
      )
      const released = vi.fn()
      onTestFinished(subscribeToRunToolRelease(released))
      return {
        released,
        setServerStatus: (status: string) => {
          serverStatus = status
        },
      }
    }

    /** Controls whether the editor holds a reconnect stream open for the interrupted run. */
    function reconnectStream(open: boolean) {
      let isOpen = open
      isReconnectStreamOpen.mockImplementation(() => isOpen)
      onTestFinished(() => {
        isReconnectStreamOpen.mockReset()
        isReconnectStreamOpen.mockReturnValue(false)
      })
      return {
        close: () => {
          isOpen = false
        },
      }
    }

    it('runs them one at a time in the order they were issued instead of rejecting them as busy', async () => {
      const { finish, launchedToolCallIds } = holdExecutions()

      executeRunToolOnClient('tool-a', 'run_block', { workflowId: 'wf-1', blockId: 'block-1' })
      executeRunToolOnClient('tool-b', 'run_block', { workflowId: 'wf-1', blockId: 'block-2' })
      executeRunToolOnClient('tool-c', 'run_workflow', { workflowId: 'wf-1' })
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a']))

      finish('tool-a')
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a', 'tool-b']))
      finish('tool-b')
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a', 'tool-b', 'tool-c']))
      finish('tool-c')
      await drain()

      expect(confirmStatuses()).toEqual([
        ['tool-a', 'success'],
        ['tool-b', 'success'],
        ['tool-c', 'success'],
      ])
    })

    it('keeps a call issued while the previous run is releasing behind the calls already waiting', async () => {
      const { finish, launchedToolCallIds } = holdExecutions()
      let issuedLate = false
      setIsExecuting.mockImplementation((workflowId: string, running: boolean) => {
        if (workflowId === 'wf-1' && !running && !issuedLate) {
          issuedLate = true
          executeRunToolOnClient('tool-late', 'run_block', { workflowId: 'wf-1', blockId: 'b' })
        }
      })
      onTestFinished(() => {
        setIsExecuting.mockReset()
      })

      executeRunToolOnClient('tool-a', 'run_block', { workflowId: 'wf-1', blockId: 'block-1' })
      executeRunToolOnClient('tool-b', 'run_block', { workflowId: 'wf-1', blockId: 'block-2' })
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a']))

      finish('tool-a')
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a', 'tool-b']))
      finish('tool-b')
      await vi.waitFor(() =>
        expect(launchedToolCallIds()).toEqual(['tool-a', 'tool-b', 'tool-late'])
      )
      finish('tool-late')
      await drain()
    })

    it('does not hold up a run of a different workflow', async () => {
      const { finish, launchedToolCallIds } = holdExecutions()

      executeRunToolOnClient('tool-a', 'run_workflow', { workflowId: 'wf-1' })
      executeRunToolOnClient('tool-other', 'run_workflow', { workflowId: 'wf-2' })
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a', 'tool-other']))

      finish('tool-a')
      finish('tool-other')
      await drain('wf-1')
      await drain('wf-2')
    })

    it('cancels a stopped call that is still waiting without ever launching it', async () => {
      const { finish, launchedToolCallIds } = holdExecutions()

      executeRunToolOnClient('tool-a', 'run_block', { workflowId: 'wf-1', blockId: 'block-1' })
      executeRunToolOnClient('tool-b', 'run_block', { workflowId: 'wf-1', blockId: 'block-2' })
      executeRunToolOnClient('tool-other-chat', 'run_block', {
        workflowId: 'wf-1',
        blockId: 'block-3',
      })
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a']))

      stopRunToolExecutions(new Set(['tool-a', 'tool-b']))

      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a', 'tool-other-chat']))
      finish('tool-other-chat')
      await drain()

      const statusByToolCall = new Map(confirmStatuses())
      expect(statusByToolCall.get('tool-a')).toBe('cancelled')
      expect(statusByToolCall.get('tool-b')).toBe('cancelled')
      expect(statusByToolCall.get('tool-other-chat')).toBe('success')
    })

    it('keeps the workflow for a run whose stream dropped until that run settles on the server', async () => {
      const { finish, launchedToolCallIds } = holdExecutions()
      const { released, setServerStatus } = interruptFirstRun('exec-interrupted')

      executeRunToolOnClient('tool-a', 'run_block', { workflowId: 'wf-1', blockId: 'block-1' })
      executeRunToolOnClient('tool-b', 'run_block', { workflowId: 'wf-1', blockId: 'block-2' })
      await vi.waitFor(() => expect(released).toHaveBeenCalledWith('wf-1'))
      await vi.waitFor(() => expect(statusFetches()).toBeGreaterThan(2))

      expect(launchedToolCallIds()).toEqual(['tool-a'])
      expect(saveExecutionPointer).toHaveBeenCalledTimes(1)
      expect(isRunToolActiveForWorkflow('wf-1')).toBe(false)

      setServerStatus('completed')
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a', 'tool-b']))
      finish('tool-b')
      await drain()
      expect(confirmStatuses()).toEqual([
        ['tool-a', 'background'],
        ['tool-b', 'success'],
      ])
    })

    it('checks a dropped run only while a call waits on it and no reconnect is following it', async () => {
      const { finish, launchedToolCallIds } = holdExecutions()
      const { released, setServerStatus } = interruptFirstRun('exec-watched')
      const reconnect = reconnectStream(true)

      executeRunToolOnClient('tool-a', 'run_block', { workflowId: 'wf-1', blockId: 'block-1' })
      await vi.waitFor(() => expect(released).toHaveBeenCalledWith('wf-1'))
      await sleep(20)
      expect(isReconnectStreamOpen).not.toHaveBeenCalled()

      executeRunToolOnClient('tool-b', 'run_block', { workflowId: 'wf-1', blockId: 'block-2' })
      await vi.waitFor(() => expect(isReconnectStreamOpen.mock.calls.length).toBeGreaterThan(2))
      expect(statusFetches()).toBe(0)
      expect(launchedToolCallIds()).toEqual(['tool-a'])

      setServerStatus('completed')
      reconnect.close()
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a', 'tool-b']))
      expect(statusFetches()).toBe(1)
      finish('tool-b')
      await drain()
    })

    it('lets waiting calls run once the dropped run settles, even if its reconnect was abandoned', async () => {
      const { finish, launchedToolCallIds } = holdExecutions()
      const { released, setServerStatus } = interruptFirstRun('exec-abandoned')
      const reconnect = reconnectStream(true)
      const running = new Map<string, boolean>()
      setIsExecuting.mockImplementation((workflowId: string, value: boolean) => {
        running.set(workflowId, value)
      })
      getWorkflowExecution.mockImplementation((workflowId: string) => ({
        isExecuting: running.get(workflowId) ?? false,
      }))
      onTestFinished(() => {
        setIsExecuting.mockReset()
        getWorkflowExecution.mockReset()
        getWorkflowExecution.mockImplementation(() => ({ isExecuting: false }))
      })

      loadExecutionPointer.mockResolvedValue({
        workflowId: 'wf-1',
        executionId: 'exec-abandoned',
        lastEventId: 3,
      })

      executeRunToolOnClient('tool-a', 'run_block', { workflowId: 'wf-1', blockId: 'block-1' })
      executeRunToolOnClient('tool-b', 'run_block', { workflowId: 'wf-1', blockId: 'block-2' })
      await vi.waitFor(() => expect(released).toHaveBeenCalledWith('wf-1'))
      // The editor's reconnect re-attaches, then the user navigates away and it is
      // cancelled, leaving the execution marked current and running in the store.
      setCurrentExecutionId('wf-1', 'exec-abandoned')
      setIsExecuting('wf-1', true)
      setServerStatus('completed')
      await vi.waitFor(() =>
        expect(isReconnectStreamOpen).toHaveBeenCalledWith('wf-1', 'exec-abandoned')
      )
      expect(launchedToolCallIds()).toEqual(['tool-a'])

      reconnect.close()
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a', 'tool-b']))
      // The abandoned run's pointer is gone before the next run saves its own.
      expect(clearExecutionPointer).toHaveBeenCalledWith('wf-1')
      expect(clearExecutionPointer.mock.invocationCallOrder[0]).toBeLessThan(
        saveExecutionPointer.mock.invocationCallOrder.at(-1) ?? 0
      )
      finish('tool-b')
      await drain()
      expect(confirmStatuses()).toEqual([
        ['tool-a', 'background'],
        ['tool-b', 'success'],
      ])
    })

    it('re-sends an undelivered completion while a later call owns the workflow', async () => {
      const { finish, launchedToolCallIds } = holdExecutions()
      let confirmsFailFor: string | null = 'tool-a'
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) =>
          confirmsFailFor && String(init?.body).includes(`"toolCallId":"${confirmsFailFor}"`)
            ? { ok: false, status: 500 }
            : { ok: true }
        )
      )

      executeRunToolOnClient('tool-a', 'run_block', { workflowId: 'wf-1', blockId: 'block-1' })
      executeRunToolOnClient('tool-b', 'run_block', { workflowId: 'wf-1', blockId: 'block-2' })
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a']))
      const firstExecutionId = await launchedExecutionId()
      finish('tool-a')
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a', 'tool-b']))

      confirmsFailFor = null
      await expect(bindRunToolToExecution('tool-a', 'wf-1')).resolves.toBe(true)

      const delivered = confirmBodies()
        .filter((body) => body.toolCallId === 'tool-a')
        .at(-1)
      expect(delivered).toMatchObject({ status: 'success', executionId: firstExecutionId })
      finish('tool-b')
      await drain()
    })

    it('treats a waiting call as already owned by this tab when the chat recovers it', async () => {
      const { finish, launchedToolCallIds } = holdExecutions()

      executeRunToolOnClient('tool-a', 'run_block', { workflowId: 'wf-1', blockId: 'block-1' })
      executeRunToolOnClient('tool-b', 'run_block', { workflowId: 'wf-1', blockId: 'block-2' })
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a']))

      await expect(bindRunToolToExecution('tool-b', 'wf-1')).resolves.toBe(true)

      finish('tool-a')
      await vi.waitFor(() => expect(launchedToolCallIds()).toEqual(['tool-a', 'tool-b']))
      finish('tool-b')
      await drain()
      expect(confirmStatuses()).toEqual([
        ['tool-a', 'success'],
        ['tool-b', 'success'],
      ])
    })
  })
})
