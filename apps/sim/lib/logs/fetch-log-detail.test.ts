import { usageLog, workflowExecutionLogs } from '@sim/db/schema'
import { queueTableRows, resetDbChainMock } from '@sim/testing'
import { traceStoreMock, traceStoreMockFns } from '@sim/testing/mocks/trace-store.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  hydrateChildTraces: vi.fn(),
}))

vi.mock('@/lib/logs/execution/trace-store', () => traceStoreMock)

vi.mock('@/lib/logs/execution/hydrate-child-traces', () => ({
  hydrateChildTraces: mocks.hydrateChildTraces,
}))

vi.mock('@/lib/logs/execution-origin', () => ({
  workflowExecutionOriginSql: () => ({ as: () => ({}) }),
}))

import { workflowLogDetailSchema } from '@/lib/api/contracts/logs'
import { readLogDetail } from '@/lib/logs/fetch-log-detail'

const mockMaterializeExecutionData = traceStoreMockFns.mockMaterializeExecutionDataForDisplay

function queueWorkflowLogRow(overrides: Record<string, unknown> = {}): void {
  queueTableRows(workflowExecutionLogs, [
    {
      id: 'log-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
      deploymentVersionId: null,
      deploymentVersion: null,
      deploymentVersionName: null,
      level: 'info',
      status: 'completed',
      trigger: 'manual',
      startedAt: new Date('2026-01-01T00:00:00.000Z'),
      endedAt: new Date('2026-01-01T00:00:01.000Z'),
      totalDurationMs: 1000,
      executionData: {},
      costTotal: '1.25',
      files: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      workflowName: 'Workflow',
      workflowDescription: null,
      workflowFolderId: null,
      workflowUserId: 'user-1',
      workflowWorkspaceId: 'workspace-1',
      workflowCreatedAt: new Date('2026-01-01T00:00:00.000Z'),
      workflowUpdatedAt: new Date('2026-01-01T00:00:00.000Z'),
      workflowArchivedAt: null,
      pausedStatus: null,
      pausedTotalPauseCount: 0,
      pausedResumedCount: 0,
      executionOrigin: null,
      ...overrides,
    },
  ])
}

const SPEND_BEARING_EXECUTION_DATA = {
  /**
   * The run-level roll-up `buildCompletedExecutionData` writes on every
   * completed run. `models` is the per-model dollar breakdown itself, so it is
   * finer-grained than the total the projection blanks.
   */
  tokens: { input: 500, output: 400, total: 900 },
  models: {
    'gpt-4': { input: 0.4, output: 0.35, total: 0.75, tokens: { total: 900 } },
  },
  cost: { total: 0.75 },
  traceSpans: [
    {
      id: 'span-1',
      name: 'Agent 1',
      type: 'agent',
      duration: 5,
      startTime: '2026-01-01T00:00:00.000Z',
      endTime: '2026-01-01T00:00:00.005Z',
      cost: { total: 0.75 },
      tokens: { total: 900 },
      /** A span's own itemization, one level below its roll-up. */
      providerTiming: {
        duration: 5,
        startTime: '2026-01-01T00:00:00.000Z',
        endTime: '2026-01-01T00:00:00.005Z',
        segments: [
          {
            type: 'model',
            name: 'gpt-4',
            startTime: 0,
            endTime: 5,
            duration: 5,
            tokens: { total: 900 },
            cost: { total: 0.75 },
          },
        ],
      },
      children: [
        {
          id: 'span-2',
          name: 'Model',
          type: 'model',
          cost: { total: 0.5 },
          tokens: { total: 400 },
        },
      ],
    },
  ],
  blockExecutions: [
    {
      id: 'block-exec-1',
      blockId: 'block-1',
      blockName: 'Agent 1',
      blockType: 'agent',
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: '2026-01-01T00:00:00.005Z',
      durationMs: 5,
      status: 'success',
      inputData: {},
      outputData: {},
      cost: { total: 0.75 },
    },
  ],
}

describe('readLogDetail', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockMaterializeExecutionData.mockResolvedValue({})
    mocks.hydrateChildTraces.mockResolvedValue({ hydrated: 0, dropped: {} })
  })

  afterAll(resetDbChainMock)

  describe("when the viewer's permission group withholds cost", () => {
    beforeEach(() => {
      queueTableRows(usageLog, [])
      mockMaterializeExecutionData.mockResolvedValue(structuredClone(SPEND_BEARING_EXECUTION_DATA))
    })

    it('still returns a log the contract accepts, with every spend figure gone', async () => {
      queueWorkflowLogRow()

      const result = await readLogDetail({
        viewerUserId: 'user-1',
        workspaceId: 'workspace-1',
        lookupColumn: 'id',
        lookupValue: 'log-1',
        hideCostInfo: true,
      })

      // The projection must stay inside the wire contract: a withheld log is
      // still a log, and a client parsing the response cannot be made to fail.
      expect(() => workflowLogDetailSchema.parse(result)).not.toThrow()

      expect(result?.cost).toBeNull()
      expect(result).not.toHaveProperty('costLedger')

      const [span] = result?.executionData.traceSpans ?? []
      expect(span).not.toHaveProperty('cost')
      expect(span).not.toHaveProperty('tokens')
      // Nested spans carry their own figures; summing children would otherwise
      // reconstruct exactly the total that was withheld.
      expect(span?.children?.[0]).not.toHaveProperty('cost')
      expect(result?.executionData.blockExecutions?.[0]).not.toHaveProperty('cost')

      // The run's own roll-up. `models` is the per-model dollar breakdown, so
      // leaving it published the finest figure of all next to a blanked total.
      expect(result?.executionData).not.toHaveProperty('tokens')
      expect(result?.executionData).not.toHaveProperty('models')
      expect(result?.executionData).not.toHaveProperty('cost')

      // Provider-timing segments itemize the span's own roll-up, so stripping
      // the span alone leaves the amount recoverable one level down.
      const [segment] = (span as { providerTiming?: { segments?: unknown[] } })?.providerTiming
        ?.segments as Array<Record<string, unknown>>
      expect(segment).toMatchObject({ name: 'gpt-4' })
      expect(segment).not.toHaveProperty('cost')
      expect(segment).not.toHaveProperty('tokens')

      // Everything the restriction does not cover is untouched.
      expect(result).toMatchObject({ id: 'log-1', status: 'completed' })
      expect(span).toMatchObject({ id: 'span-1', name: 'Agent 1' })
    })
  })

  describe('an outline read', () => {
    const STORED_EXECUTION_DATA = {
      finalOutput: { answer: 'done' },
      traceSpans: [{ id: 'span-block', name: 'Custom block', type: 'workflow' }],
    }
    /** A custom block's child run, joined in after the trace store read, with its content. */
    const hydratedChild = {
      id: 'span-child',
      name: 'Agent 1',
      type: 'agent',
      input: { prompt: 'x'.repeat(1000) },
      output: { content: 'y'.repeat(1000) },
      children: [{ id: 'span-model', name: 'Model', type: 'model', thinking: 'reasoning' }],
    }

    beforeEach(() => {
      queueTableRows(usageLog, [])
      mockMaterializeExecutionData.mockResolvedValue(structuredClone(STORED_EXECUTION_DATA))
      mocks.hydrateChildTraces.mockImplementation(
        async (spans: Array<{ children?: unknown[] }>) => {
          spans[0].children = [structuredClone(hydratedChild)]
          return { hydrated: 1, dropped: {} }
        }
      )
    })

    function read(outlineTraceSpans: boolean) {
      queueWorkflowLogRow()
      return readLogDetail({
        viewerUserId: 'user-1',
        workspaceId: 'workspace-1',
        lookupColumn: 'id',
        lookupValue: 'log-1',
        hideCostInfo: false,
        outlineTraceSpans,
      })
    }

    it('asks the trace store for an outline, outlines joined child runs, and says so', async () => {
      const result = await read(true)

      expect(() => workflowLogDetailSchema.parse(result)).not.toThrow()
      expect(mockMaterializeExecutionData).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        {
          omitTraceSpanContent: true,
        }
      )
      expect(result?.executionData.traceSpanContentOmitted).toBe(true)
      const child = result?.executionData.traceSpans?.[0]?.children?.[0]
      expect(child).toMatchObject({ id: 'span-child', name: 'Agent 1' })
      for (const key of ['input', 'output']) expect(child).not.toHaveProperty(key)
      expect(child?.children?.[0]).not.toHaveProperty('thinking')
      expect(result?.executionData.finalOutput).toEqual({ answer: 'done' })
    })

    it('is opt-in: a default read keeps every span whole', async () => {
      const result = await read(false)

      expect(result?.executionData).not.toHaveProperty('traceSpanContentOmitted')
      expect(result?.executionData.traceSpans?.[0]?.children?.[0]).toEqual(hydratedChild)
    })
  })
})
