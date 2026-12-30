import { usageLog, workflow, workflowExecutionLogs, workspace } from '@sim/db/schema'
import {
  dbChainMockFns,
  flattenMockConditions,
  loggerMock,
  queueTableRows,
  resetDbChainMock,
} from '@sim/testing'
import {
  billingAttributionMock,
  billingAttributionMockFns,
} from '@sim/testing/mocks/billing-attribution.mock'
import {
  billingSubscriptionMock,
  billingSubscriptionMockFns,
} from '@sim/testing/mocks/billing-subscription.mock'
import { billingThresholdMock } from '@sim/testing/mocks/billing-threshold.mock'
import {
  billingUsageLogMock,
  billingUsageLogMockFns,
} from '@sim/testing/mocks/billing-usage-log.mock'
import {
  billingUsageMonitorMock,
  billingUsageMonitorMockFns,
} from '@sim/testing/mocks/billing-usage-monitor.mock'
import { billingUsageMock, billingUsageMockFns } from '@sim/testing/mocks/billing-usage.mock'
import { maskClientMock, maskClientMockFns } from '@sim/testing/mocks/mask-client.mock'
import { isPlainRecord } from '@sim/utils/object'
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { recordUsage } from '@/lib/billing/core/usage-log'
import { ExecutionLogger } from '@/lib/logs/execution/logger'
import { SECRET_PROJECTION_VERSION } from '@/lib/logs/execution/trace-store'
import type { WorkflowExecutionLog } from '@/lib/logs/types'
import { emitExecutionCompletedEvent } from '@/lib/workspace-events/emitter'
import type { SerializableExecutionState } from '@/executor/execution/types'

billingUsageMonitorMockFns.mockCheckUsageStatus.mockResolvedValue({
  limit: 100,
  percentUsed: 50,
  currentUsage: 50,
  isExceeded: false,
  isWarning: false,
  scope: 'user',
  organizationId: null,
})
billingUsageMockFns.mockGetOrgUsageLimit.mockResolvedValue({ limit: 1000 })
billingUsageMockFns.mockMaybeSendUsageThresholdEmail.mockResolvedValue(undefined)
billingUsageLogMockFns.mockRecordUsage.mockResolvedValue(undefined)
billingUsageLogMockFns.mockStableEventKey.mockImplementation((parts: Record<string, unknown>) =>
  JSON.stringify(parts)
)
billingUsageLogMockFns.mockDeriveBillingContext.mockImplementation((userId: string) => ({
  billingEntity: { type: 'user', id: userId },
  billingPeriod: { start: new Date('2024-01-01'), end: new Date('2024-02-01') },
}))

billingAttributionMockFns.mockResolveBillingAttribution.mockImplementation(
  ({ actorUserId, workspaceId }: { actorUserId: string; workspaceId: string }) =>
    Promise.resolve({
      actorUserId,
      workspaceId,
      billedAccountUserId: 'payer-1',
      organizationId: 'org-1',
      billingEntity: { type: 'organization', id: 'org-1' },
      billingPeriod: {
        start: '2024-01-01T00:00:00.000Z',
        end: '2024-02-01T00:00:00.000Z',
      },
      payerSubscription: null,
    })
)
billingAttributionMockFns.mockToBillingContext.mockImplementation((attribution) => ({
  billingEntity: attribution.billingEntity,
  billingPeriod: {
    start: new Date(attribution.billingPeriod.start),
    end: new Date(attribution.billingPeriod.end),
  },
}))

billingSubscriptionMockFns.mockGetHighestPriorityPersonalSubscription.mockImplementation(() =>
  Promise.resolve(null)
)
billingSubscriptionMockFns.mockGetHighestPrioritySubscription.mockImplementation(() =>
  Promise.resolve(null)
)

afterAll(resetDbChainMock)

// Mock billing modules
vi.mock('@/lib/billing/core/subscription', () => billingSubscriptionMock)

vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)

vi.mock('@/lib/billing/calculations/usage-monitor', () => billingUsageMonitorMock)

vi.mock('@/lib/billing/core/usage', () => billingUsageMock)

vi.mock('@/lib/billing/core/usage-log', () => billingUsageLogMock)

vi.mock('@/lib/guardrails/mask-client', () => maskClientMock)

vi.mock('@/lib/billing/threshold-billing', () => billingThresholdMock)

// Mock security module
vi.mock('@/lib/core/security/redaction', () => ({
  redactApiKeys: vi.fn((data) => data),
}))

// Mock display filters
vi.mock('@/lib/core/utils/display-filters', () => ({
  filterForDisplay: vi.fn((data) => data),
}))

// Mock workspace event emission
vi.mock('@/lib/workspace-events/emitter', () => ({
  emitExecutionCompletedEvent: vi.fn(() => Promise.resolve()),
}))

vi.mock('@/lib/logs/execution/progress-markers', () => ({
  clearProgressMarkers: vi.fn(() => Promise.resolve()),
  getProgressMarkers: vi.fn(() => Promise.resolve(null)),
  pickLatestCompletedMarker: vi.fn((current, persisted) => current ?? persisted),
  pickLatestStartedMarker: vi.fn((current, persisted) => current ?? persisted),
}))

// Mock snapshot service
vi.mock('@/lib/logs/execution/snapshot/service', () => ({
  snapshotService: {
    resolveSnapshot: vi.fn(() =>
      Promise.resolve({ id: 'snapshot-123', workflowId: 'workflow-123', stateHash: 'hash' })
    ),
    rememberReferencedSnapshot: vi.fn(),
  },
}))

describe('ExecutionLogger', () => {
  let logger: ExecutionLogger

  beforeEach(() => {
    logger = new ExecutionLogger()
    resetDbChainMock()
    maskClientMockFns.mockMaskPIIBatchViaHttp.mockReset()
  })

  describe('interface implementation', () => {
    test('marks new execution rows as contract-aware before any provenance is available', async () => {
      dbChainMockFns.returning.mockResolvedValueOnce([
        {
          id: 'log-1',
          workflowId: 'workflow-123',
          executionId: 'execution-123',
          stateSnapshotId: 'snapshot-123',
          level: 'info',
          trigger: 'api',
          startedAt: new Date('2026-08-04T00:00:00.000Z'),
          endedAt: null,
          totalDurationMs: null,
          executionData: {},
          createdAt: new Date('2026-08-04T00:00:00.000Z'),
        },
      ])

      await logger.startWorkflowExecution({
        workflowId: 'workflow-123',
        workspaceId: 'workspace-123',
        executionId: 'execution-123',
        trigger: {
          type: 'api',
          source: 'api',
          timestamp: '2026-08-04T00:00:00.000Z',
        },
        environment: {
          variables: {},
          workflowId: 'workflow-123',
          executionId: 'execution-123',
          userId: 'user-123',
          workspaceId: 'workspace-123',
        },
        workflowState: { blocks: {}, edges: [], loops: {}, parallels: {} },
      })

      expect(dbChainMockFns.values).toHaveBeenCalledWith(
        expect.objectContaining({
          executionData: expect.objectContaining({
            secretProjectionVersion: SECRET_PROJECTION_VERSION,
          }),
        })
      )
    })

    test('preserves a cancellation that wins the completion update race', async () => {
      const startedAt = new Date('2026-08-03T12:00:00.000Z')
      const createdAt = new Date('2026-08-03T12:00:00.000Z')
      const runningLog = {
        id: 'log-1',
        workflowId: 'workflow-1',
        workspaceId: 'workspace-1',
        executionId: 'execution-1',
        stateSnapshotId: 'snapshot-1',
        level: 'info',
        status: 'running',
        trigger: 'api',
        startedAt,
        endedAt: null,
        totalDurationMs: null,
        executionData: {},
        createdAt,
      }
      const cancelledLog = {
        ...runningLog,
        status: 'cancelled',
        endedAt: new Date('2026-08-03T12:00:01.000Z'),
        totalDurationMs: 1000,
        executionData: { finalOutput: { cancelled: true } },
      }
      queueTableRows(workflowExecutionLogs, [runningLog])
      queueTableRows(workflowExecutionLogs, [cancelledLog])
      dbChainMockFns.returning.mockResolvedValueOnce([])
      vi.spyOn(logger as any, 'applyPiiRedaction').mockImplementation(
        async (_workspaceId: unknown, payload: unknown) => payload
      )
      vi.spyOn(logger as any, 'recordExecutionUsage').mockResolvedValue({
        recordedIncrement: 0,
        costTotalRefined: false,
      })

      const result = await logger.completeWorkflowExecution({
        executionId: 'execution-1',
        endedAt: '2026-08-03T12:00:02.000Z',
        totalDurationMs: 2000,
        costSummary: {
          totalCost: 0,
          totalInputCost: 0,
          totalOutputCost: 0,
          totalTokens: 0,
          totalPromptTokens: 0,
          totalCompletionTokens: 0,
          baseExecutionCharge: 0,
          models: {},
        },
        finalOutput: { completed: true },
        traceSpans: [],
      })

      const completionGuard = dbChainMockFns.where.mock.calls
        .flatMap(([condition]) => flattenMockConditions(condition))
        .find(
          (condition) =>
            Array.isArray(condition.strings) &&
            String(Array.from(condition.strings as string[])).includes("!= 'cancelled'")
        )
      expect(completionGuard).toBeDefined()
      expect(result.executionData).toEqual(cancelledLog.executionData)
      expect(emitExecutionCompletedEvent).not.toHaveBeenCalled()
    })

    const EMPTY_STATE = {
      blockStates: {},
      executedBlocks: [],
      blockLogs: [],
      decisions: { router: {}, condition: {} },
      completedLoops: [],
      activeExecutionPath: [],
    }
    const RUN_PROVENANCE = { version: 1, complete: true, entries: [] }

    /**
     * Drives a real completion and returns the `execution_data` actually written.
     * `redactedState` stands in for the PII pass, which either hands back a
     * redacted state or none at all.
     */
    async function completeAndReadWrite(params: {
      executionState?: SerializableExecutionState
      redactedState?: SerializableExecutionState
      /** Runs the real log-stage PII pass instead of standing in for it. */
      realRedaction?: boolean
      finalOutput?: Record<string, unknown>
      /** What the row holds from the run's start. */
      startedWith?: Record<string, unknown>
    }) {
      const startedAt = new Date('2026-08-11T00:00:00.000Z')
      queueTableRows(workflowExecutionLogs, [
        {
          id: 'log-1',
          workflowId: 'workflow-1',
          workspaceId: 'workspace-1',
          executionId: 'execution-1',
          stateSnapshotId: 'snapshot-1',
          level: 'info',
          status: 'running',
          trigger: 'api',
          startedAt,
          endedAt: null,
          totalDurationMs: null,
          executionData: params.startedWith ?? {},
          createdAt: startedAt,
        },
      ])
      dbChainMockFns.returning.mockResolvedValueOnce([
        { id: 'log-1', executionData: {}, startedAt, createdAt: startedAt },
      ])
      const internals = logger as unknown as {
        applyPiiRedaction: (workspaceId: string, payload: Record<string, unknown>) => unknown
        recordExecutionUsage: () => Promise<{
          recordedIncrement: number
          costTotalRefined: boolean
        }>
      }
      if (!params.realRedaction) {
        vi.spyOn(internals, 'applyPiiRedaction').mockImplementation(
          async (_workspaceId: string, payload: Record<string, unknown>) =>
            Object.hasOwn(params, 'redactedState')
              ? { ...payload, executionState: params.redactedState }
              : payload
        )
      }
      vi.spyOn(internals, 'recordExecutionUsage').mockResolvedValue({
        recordedIncrement: 0,
        costTotalRefined: false,
      })

      await logger.completeWorkflowExecution({
        executionId: 'execution-1',
        endedAt: '2026-08-11T00:00:02.000Z',
        totalDurationMs: 2000,
        costSummary: {
          totalCost: 0,
          totalInputCost: 0,
          totalOutputCost: 0,
          totalTokens: 0,
          totalPromptTokens: 0,
          totalCompletionTokens: 0,
          baseExecutionCharge: 0,
          models: {},
        },
        finalOutput: params.finalOutput ?? { completed: true },
        traceSpans: [],
        ...(params.executionState ? { executionState: params.executionState } : {}),
      })

      return dbChainMockFns.set.mock.calls
        .map(([values]: [{ executionData?: unknown }]) => values?.executionData)
        .find((data): data is Record<string, unknown> => isPlainRecord(data))
    }

    /**
     * The display projection rebuilds its redaction registry from this key.
     * Compaction drops `executionState`, so the run provenance has to reach the
     * row independently of it or truncated runs render as an empty trace.
     */
    test.each([
      ['redaction preserves the state', EMPTY_STATE],
      ['redaction drops the state entirely', undefined],
    ])('lifts run provenance onto the top-level key when %s', async (_case, redactedState) => {
      const written = await completeAndReadWrite({
        executionState: {
          ...EMPTY_STATE,
          resolvedSecretTraceProvenance: RUN_PROVENANCE,
        } as unknown as SerializableExecutionState,
        redactedState: redactedState as SerializableExecutionState | undefined,
      })

      expect(written?.resolvedSecretTraceProvenance).toEqual(RUN_PROVENANCE)
    })

    test('preserves completion-provided billing attribution when the start row is legacy', () => {
      const loggerInstance = new ExecutionLogger() as any
      const billingAttribution = {
        actorUserId: 'external-actor',
        workspaceId: 'workspace-123',
        organizationId: 'org-123',
        billedAccountUserId: 'owner-123',
        billingEntity: { type: 'organization', id: 'org-123' },
        billingPeriod: {
          start: '2026-07-01T00:00:00.000Z',
          end: '2026-08-01T00:00:00.000Z',
        },
        payerSubscription: null,
      }

      const completedData = loggerInstance.buildCompletedExecutionData({
        existingExecutionData: {},
        billingAttribution,
        traceSpans: [],
        finalOutput: {},
        executionCost: {
          tokens: { input: 0, output: 0, total: 0 },
          models: {},
        },
      })

      expect(completedData.billingAttribution).toEqual(billingAttribution)
    })

    test('preserves server-only lifecycle metadata after execution-state PII masking', () => {
      const loggerInstance = new ExecutionLogger() as unknown as {
        preservePrivateExecutionStateMetadata(
          redactedState: SerializableExecutionState | undefined,
          originalState: SerializableExecutionState | undefined
        ): SerializableExecutionState | undefined
      }
      const provenance = {
        version: 1 as const,
        complete: true,
        entries: [{ name: 'API_SECRET', encryptedValue: 'enc:original-ciphertext' }],
      }
      const trustedLargeValueAccess = {
        executionIds: ['execution-1'],
        largeValueKeys: ['execution/workspace-1/workflow-1/execution-1/value.json'],
        fileKeys: ['workspace-1/file-1'],
      }
      const originalState: SerializableExecutionState = {
        blockStates: {},
        executedBlocks: [],
        blockLogs: [],
        decisions: { router: {}, condition: {} },
        completedLoops: [],
        activeExecutionPath: [],
        resolvedSecretTraceProvenance: provenance,
        trustedLargeValueAccess,
      }
      const redactedState: SerializableExecutionState = {
        ...originalState,
        resolvedSecretTraceProvenance: {
          ...provenance,
          entries: [{ name: 'API_SECRET', encryptedValue: '[MASKED]' }],
        },
        trustedLargeValueAccess: {
          executionIds: [],
          largeValueKeys: [],
          fileKeys: [],
        },
      }

      const preserved = loggerInstance.preservePrivateExecutionStateMetadata(
        redactedState,
        originalState
      )

      expect(preserved?.resolvedSecretTraceProvenance).toBe(provenance)
      expect(preserved?.trustedLargeValueAccess).toBe(trustedLargeValueAccess)
      expect(preserved?.blockStates).toEqual(redactedState.blockStates)
    })

    test('keeps encrypted provenance sidecars intact through log PII redaction', async () => {
      queueTableRows(workspace, [
        {
          orgSettings: {
            piiRedaction: { rules: [{ workspaceId: null, entityTypes: ['PHONE_NUMBER'] }] },
          },
        },
      ])
      maskClientMockFns.mockMaskPIIBatchViaHttp.mockImplementation(async (texts: string[]) => ({
        masked: texts.map((text) => text.replace(/\d{7,}/g, '<PHONE_NUMBER>')),
        scrubbedCount: 0,
      }))
      const sidecar = (encryptedValue: string) => ({
        version: 1 as const,
        complete: true,
        entries: [{ name: 'API_SECRET', encryptedValue }],
      })
      const finalOutputProvenance = sidecar('9f3c2a5551234567e0:4b18093327716650aa:0c1d')
      const workflowInputProvenance = sidecar('1e2f5550001111e0:77a0384460007799bb:9d8e')
      const loopInputProvenance = sidecar('3a4b5552223333c0:66b0129930004455cc:5f6a')
      const parallelOutputProvenance = sidecar('7c8d5554445555a0:11b0567780009911dd:2e3f')

      const written = await completeAndReadWrite({
        realRedaction: true,
        finalOutput: { reply: 'Call me at 5551234567' },
        executionState: {
          ...EMPTY_STATE,
          sourceExecutionId: 'execution-20260811123456789',
          resolvedSecretTraceProvenance: RUN_PROVENANCE,
          resolvedSecretTraceCheckpointVersion: 1,
          finalOutputResolvedSecretTraceProvenance: finalOutputProvenance,
          workflowInputResolvedSecretTraceProvenance: workflowInputProvenance,
          loopExecutions: {
            loop1: {
              iteration: 0,
              items: ['Call 5559876543'],
              inputResolvedSecretTraceProvenance: loopInputProvenance,
            },
          },
          parallelExecutions: {
            parallel1: { resolvedSecretTraceProvenance: parallelOutputProvenance },
          },
        } as SerializableExecutionState,
      })

      const state = written?.executionState as SerializableExecutionState | undefined
      expect(written?.finalOutput).toEqual({ reply: 'Call me at <PHONE_NUMBER>' })
      expect(state?.loopExecutions?.loop1?.items).toEqual(['Call <PHONE_NUMBER>'])
      expect(state?.finalOutputResolvedSecretTraceProvenance).toEqual(finalOutputProvenance)
      expect(state?.workflowInputResolvedSecretTraceProvenance).toEqual(workflowInputProvenance)
      expect(state?.loopExecutions?.loop1?.inputResolvedSecretTraceProvenance).toEqual(
        loopInputProvenance
      )
      expect(state?.parallelExecutions?.parallel1?.resolvedSecretTraceProvenance).toEqual(
        parallelOutputProvenance
      )
      expect(state?.sourceExecutionId).toBe('execution-20260811123456789')
    })

    test('keeps the invoking run readable when log PII redaction matches its id', async () => {
      queueTableRows(workspace, [
        {
          orgSettings: {
            piiRedaction: { rules: [{ workspaceId: null, entityTypes: ['PHONE_NUMBER'] }] },
          },
        },
      ])
      maskClientMockFns.mockMaskPIIBatchViaHttp.mockImplementation(async (texts: string[]) => ({
        masked: texts.map((text) => text.replace(/\d{7,}/g, '<PHONE_NUMBER>')),
        scrubbedCount: 0,
      }))
      const executionId = '55512345-6789-4abc-8def-555123456789'

      const written = await completeAndReadWrite({
        realRedaction: true,
        startedWith: {
          correlation: {
            source: 'custom_block',
            executionId,
            requestId: 'request-1',
            workflowId: 'workflow-1',
            path: 'call-5551234567',
          },
        },
      })

      expect(written?.correlation).toMatchObject({
        source: 'custom_block',
        executionId,
        path: 'call-<PHONE_NUMBER>',
      })
    })

    test('summarizes oversized execution data before storage', () => {
      const loggerInstance = new ExecutionLogger() as any
      const largePayload = 'x'.repeat(1_100_000)
      const executionState = {
        blockStates: {
          blockA: {
            output: { data: largePayload },
            executed: true,
            executionTime: 10,
          },
        },
        executedBlocks: ['blockA'],
        blockLogs: [
          {
            blockId: 'blockA',
            blockName: 'HTTP',
            blockType: 'api',
            startedAt: '2025-01-01T00:00:00.000Z',
            endedAt: '2025-01-01T00:00:01.000Z',
            durationMs: 1000,
            success: true,
            executionOrder: 1,
            input: { url: 'https://example.com/image.jpg', data: largePayload },
            output: { data: largePayload },
          },
        ],
        decisions: { router: {}, condition: {} },
        completedLoops: [],
        activeExecutionPath: [],
      }

      const completedData = loggerInstance.buildCompletedExecutionData({
        traceSpans: [
          {
            id: 'workflow-execution',
            name: 'Workflow Execution',
            type: 'workflow',
            duration: 1000,
            startTime: '2025-01-01T00:00:00.000Z',
            endTime: '2025-01-01T00:00:01.000Z',
            status: 'success',
            children: [
              {
                id: 'blockA-1',
                name: 'HTTP',
                type: 'api',
                duration: 1000,
                startTime: '2025-01-01T00:00:00.000Z',
                endTime: '2025-01-01T00:00:01.000Z',
                status: 'success',
                blockId: 'blockA',
                executionOrder: 1,
                input: { url: 'https://example.com/image.jpg', data: largePayload },
                output: { data: largePayload },
              },
            ],
          },
        ],
        finalOutput: { data: largePayload },
        executionState,
        finalizationPath: 'completed',
        executionCost: {
          tokens: { input: 0, output: 0, total: 0 },
          models: {},
        },
      })

      const compacted = loggerInstance.compactExecutionDataForStorage(
        completedData,
        'execution-oversized'
      )
      const storedBytes = Buffer.byteLength(JSON.stringify(compacted), 'utf8')

      expect(storedBytes).toBeLessThanOrEqual(3 * 1024 * 1024)
      expect(compacted.executionDataTruncated).toBe(true)
      expect(compacted.secretProjectionVersion).toBe(SECRET_PROJECTION_VERSION)
      expect(compacted.executionState).toBeUndefined()
      expect(compacted.executionStateSummary).toEqual({
        executedBlockCount: 1,
        blockLogCount: 1,
        completedLoopCount: 0,
        activeExecutionPathLength: 0,
        pendingQueueLength: 0,
      })
      expect(compacted.traceSpans?.[0]?.children?.[0]).not.toHaveProperty('input')
    })

    test('retains the trusted Copilot binding in metadata-only compaction', () => {
      const loggerInstance = new ExecutionLogger() as unknown as {
        compactExecutionDataForStorage(
          executionData: WorkflowExecutionLog['executionData'],
          executionId: string
        ): WorkflowExecutionLog['executionData']
      }
      const correlation = {
        executionId: 'execution-metadata-only',
        requestId: 'request-1',
        source: 'workflow' as const,
        workflowId: 'workflow-1',
        copilotToolCallId: 'tool-call-1',
      }

      const compacted = loggerInstance.compactExecutionDataForStorage(
        {
          environment: {
            variables: { OVERSIZED: 'x'.repeat(3.5 * 1024 * 1024) },
            workflowId: 'workflow-1',
            executionId: 'execution-metadata-only',
            userId: 'user-1',
            workspaceId: 'workspace-1',
          },
          correlation,
          secretProjectionVersion: SECRET_PROJECTION_VERSION,
          hasTraceSpans: false,
          traceSpanCount: 0,
        },
        'execution-metadata-only'
      )

      expect(compacted.executionDataTruncated).toBe(true)
      expect(compacted.secretProjectionVersion).toBe(SECRET_PROJECTION_VERSION)
      expect(compacted.correlation).toEqual(correlation)
      expect(compacted).not.toHaveProperty('environment')
    })

    test('retains tool-call structure when aggregate trace content exceeds the compaction cap', () => {
      const loggerInstance = new ExecutionLogger() as unknown as {
        compactExecutionDataForStorage(
          executionData: WorkflowExecutionLog['executionData'],
          executionId: string
        ): WorkflowExecutionLog['executionData']
      }
      const oversizedContent = 'x'.repeat(9_000)
      const modelToolCalls = Array.from({ length: 200 }, (_, index) => ({
        id: `model-call-${index}-${'m'.repeat(40)}`,
        name: 'lookup',
        arguments: oversizedContent,
      }))
      const toolCalls = Array.from({ length: 200 }, (_, index) => ({
        id: `legacy-call-${index}-${'l'.repeat(40)}`,
        name: 'legacy_lookup',
        duration: 1,
        startTime: '2025-01-01T00:00:00.000Z',
        endTime: '2025-01-01T00:00:00.001Z',
        status: 'success' as const,
        input: oversizedContent,
        output: oversizedContent,
        error: oversizedContent,
      }))

      const compacted = loggerInstance.compactExecutionDataForStorage(
        {
          traceSpans: [
            {
              id: 'span-1',
              name: 'Agent',
              type: 'agent',
              duration: 1,
              startTime: '2025-01-01T00:00:00.000Z',
              endTime: '2025-01-01T00:00:00.001Z',
              status: 'success',
              modelToolCalls,
              toolCalls,
            },
          ],
          finalOutput: { data: 'y'.repeat(1_100_000) },
        },
        'execution-tool-structure'
      )

      expect(compacted.executionDataTruncated).toBe(true)
      expect(compacted.traceSpans?.[0]?.modelToolCalls).toHaveLength(modelToolCalls.length)
      expect(compacted.traceSpans?.[0]?.modelToolCalls?.[0]).toEqual({
        id: modelToolCalls[0].id,
        name: 'lookup',
      })
      expect(compacted.traceSpans?.[0]?.toolCalls).toHaveLength(toolCalls.length)
      expect(compacted.traceSpans?.[0]?.toolCalls?.[0]).toEqual(
        expect.objectContaining({
          id: toolCalls[0].id,
          name: 'legacy_lookup',
          status: 'success',
        })
      )
      expect(compacted.traceSpans?.[0]?.toolCalls?.[0]).not.toHaveProperty('input')
      expect(compacted.traceSpans?.[0]?.toolCalls?.[0]).not.toHaveProperty('output')
      expect(compacted.traceSpans?.[0]?.toolCalls?.[0]).not.toHaveProperty('error')
    })

    const PROVENANCE = { version: 1, complete: true, entries: [] } as const

    function buildSpans(spanCount: number, ioBytes: number) {
      const payload = 'x'.repeat(ioBytes)
      return Array.from({ length: spanCount }, (_unused, index) => ({
        id: `span-${index}`,
        name: `Block ${index}`,
        type: 'function',
        duration: 1,
        startTime: '2025-01-01T00:00:00.000Z',
        endTime: '2025-01-01T00:00:01.000Z',
        status: 'success' as const,
        output: { data: payload },
      }))
    }

    function compactWithProvenance(traceSpans: unknown[], finalOutput: unknown) {
      const loggerInstance = new ExecutionLogger() as unknown as {
        compactExecutionDataForStorage: (
          data: Record<string, unknown>,
          executionId: string
        ) => Record<string, unknown>
      }
      return loggerInstance.compactExecutionDataForStorage(
        {
          secretProjectionVersion: SECRET_PROJECTION_VERSION,
          resolvedSecretTraceProvenance: PROVENANCE,
          hasTraceSpans: true,
          traceSpanCount: traceSpans.length,
          finalOutput,
          executionState: {
            blockStates: {},
            executedBlocks: [],
            blockLogs: [],
            decisions: { router: {}, condition: {} },
            completedLoops: [],
            activeExecutionPath: [],
            resolvedSecretTraceProvenance: PROVENANCE,
          },
          traceSpans,
        },
        'execution-provenance'
      )
    }

    test('preserves run provenance through the summarized compaction tier', () => {
      // One oversized value: summarization alone brings the row under the cap.
      const compacted = compactWithProvenance(buildSpans(1, 4 * 1024 * 1024), {
        data: 'x'.repeat(4 * 1024 * 1024),
      })

      expect(compacted.executionDataTruncated).toBe(true)
      expect(compacted.executionDataTruncationReason).toContain('were summarized')
      expect(compacted.executionState).toBeUndefined()
      expect(compacted.resolvedSecretTraceProvenance).toEqual(PROVENANCE)
    })

    test('drops run provenance from the metadata-only tier, which stores no spans', () => {
      // That tier keeps no traceSpans, so provenance there buys nothing and
      // would put an unbounded value in the last-resort size floor.
      const compacted = compactWithProvenance(buildSpans(20_000, 8), {})

      expect(compacted.executionDataTruncationReason).toContain('only execution metadata')
      expect(compacted.traceSpans).toBeUndefined()
      expect(compacted.resolvedSecretTraceProvenance).toBeUndefined()
    })
  })

  describe('file extraction', () => {
    test('should deduplicate files with same ID', () => {
      const loggerInstance = new ExecutionLogger()
      const extractFilesMethod = (loggerInstance as any).extractFilesFromExecution.bind(
        loggerInstance
      )

      const duplicateFile = {
        id: 'file-1',
        name: 'test.pdf',
        size: 1024,
        type: 'application/pdf',
        url: 'https://example.com/file.pdf',
        key: 'uploads/file.pdf',
      }

      const traceSpans = [
        { id: 'span-1', output: { files: [duplicateFile] } },
        { id: 'span-2', output: { files: [duplicateFile] } },
      ]

      const files = extractFilesMethod(traceSpans, null, null)
      expect(files).toHaveLength(1)
    })

    test('should handle deeply nested file objects', () => {
      const loggerInstance = new ExecutionLogger()
      const extractFilesMethod = (loggerInstance as any).extractFilesFromExecution.bind(
        loggerInstance
      )

      const traceSpans = [
        {
          id: 'span-1',
          output: {
            nested: {
              deeply: {
                files: [
                  {
                    id: 'nested-file-1',
                    name: 'nested.json',
                    size: 128,
                    type: 'application/json',
                    url: 'https://example.com/nested.json',
                    key: 'nested/file.json',
                  },
                ],
              },
            },
          },
        },
      ]

      const files = extractFilesMethod(traceSpans, null, null)
      expect(files).toHaveLength(1)
      expect(files[0].name).toBe('nested.json')
    })
  })
})

describe('recordExecutionUsage for a workflow that no longer exists', () => {
  const executionLoggerLog =
    loggerMock.createLogger.mock.results[
      loggerMock.createLogger.mock.calls.findIndex(([name]) => name === 'ExecutionLogger')
    ]?.value
  const costSummary = {
    totalCost: 0.005,
    totalInputCost: 0,
    totalOutputCost: 0,
    totalTokens: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    baseExecutionCharge: 0.005,
    models: {},
  }

  beforeEach(() => {
    resetDbChainMock()
  })

  const record = () =>
    (
      new ExecutionLogger() as unknown as {
        recordExecutionUsage: (...args: unknown[]) => Promise<unknown>
      }
    ).recordExecutionUsage(
      'workflow-1',
      costSummary,
      'api',
      'exec-1',
      'user-1',
      undefined,
      true,
      'ws-1'
    )

  test('records nothing and logs at info when the whole workspace was deleted', async () => {
    queueTableRows(workflow, [])
    queueTableRows(workspace, [])

    await expect(record()).resolves.toEqual({
      recordedIncrement: 0,
      costTotalRefined: false,
      ledgerCurrent: true,
    })

    expect(recordUsage).not.toHaveBeenCalled()
    expect(executionLoggerLog?.error).not.toHaveBeenCalled()
    expect(executionLoggerLog?.info).toHaveBeenCalledWith(
      "Skipped usage recording: the run's workspace was deleted"
    )
  })
})

describe('recordExecutionUsage boundary-delta reconciliation', () => {
  let logger: any

  beforeEach(() => {
    logger = new ExecutionLogger() as any
    resetDbChainMock()
  })

  const costSummary = (overrides: Record<string, unknown> = {}) => ({
    totalCost: 0,
    totalInputCost: 0,
    totalOutputCost: 0,
    totalTokens: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    baseExecutionCharge: 0.005,
    models: {},
    charges: {},
    ...overrides,
  })
  const billingContext = {
    billingEntity: { type: 'organization' as const, id: 'org-1' },
    billingPeriod: {
      start: new Date('2026-07-01T00:00:00.000Z'),
      end: new Date('2026-08-01T00:00:00.000Z'),
    },
  }

  // recordExecutionUsage reads two tables: the workflow row (from(workflow)
  // ... .limit(1)), then the already-billed usage_log rows (from(usageLog)
  // ... .groupBy(...)). Route each result set by its table.
  const mockDb = (billedRows: Array<Record<string, unknown>>) => {
    queueTableRows(workflow, [{ id: 'workflow-1', workspaceId: 'ws-1' }])
    queueTableRows(usageLog, billedRows)
  }

  const run = (
    summary: ReturnType<typeof costSummary>,
    billedRows: Array<Record<string, unknown>>
  ) => {
    mockDb(billedRows)
    return logger.recordExecutionUsage(
      'workflow-1',
      summary,
      'api',
      'exec-1',
      'user-1',
      billingContext
    )
  }

  const lastEntries = () => vi.mocked(recordUsage).mock.calls[0][0].entries

  test('fresh completion records all targets (base fee + model) and returns the increment', async () => {
    const recorded = await run(
      costSummary({
        models: {
          'gpt-4o': {
            total: 1,
            input: 0.6,
            output: 0.4,
            tokens: { input: 10, output: 5, total: 15 },
          },
        },
      }),
      []
    )

    expect(recordUsage).toHaveBeenCalledTimes(1)
    expect(lastEntries()).toEqual([
      expect.objectContaining({
        category: 'fixed',
        source: 'workflow',
        description: 'execution_fee',
        cost: 0.005,
      }),
      expect.objectContaining({
        category: 'model',
        source: 'workflow',
        description: 'gpt-4o',
        cost: 1,
      }),
    ])
    // Returns the amount recorded at this boundary (drives threshold-email math).
    expect(recorded.recordedIncrement).toBeCloseTo(1.005, 8)
    // cost_total is refined to the exact ledger sum inside the locked tx.
    expect(dbChainMockFns.update).toHaveBeenCalledTimes(1)
  })

  test('leaves Mothership model spend to cumulative update-cost while ledgering ordinary models', async () => {
    const setCostTotalMock = vi.fn(() => ({ where: () => Promise.resolve() }))
    dbChainMockFns.update.mockReturnValueOnce({ set: setCostTotalMock })

    const recorded = await run(
      costSummary({
        totalCost: 1.505,
        models: {
          mothership: {
            total: 0.5,
            input: 0.2,
            output: 0.3,
            tokens: { input: 200, output: 300, total: 500 },
          },
          'gpt-4o': {
            total: 1,
            input: 0.4,
            output: 0.6,
            tokens: { input: 400, output: 600, total: 1000 },
          },
        },
        workflowLedgerModels: {
          'gpt-4o': {
            total: 1,
            input: 0.4,
            output: 0.6,
            tokens: { input: 400, output: 600, total: 1000 },
          },
        },
      }),
      []
    )

    expect(lastEntries()).toEqual([
      expect.objectContaining({ category: 'fixed', description: 'execution_fee', cost: 0.005 }),
      expect.objectContaining({ category: 'model', description: 'gpt-4o', cost: 1 }),
    ])
    expect(lastEntries()).not.toContainEqual(
      expect.objectContaining({ category: 'model', description: 'mothership' })
    )
    expect(recorded.recordedIncrement).toBeCloseTo(1.005, 8)
    expect(setCostTotalMock).toHaveBeenCalledWith({ costTotal: '1.505' })
  })

  test('resume records only the increment over what is already billed', async () => {
    await run(
      costSummary({
        models: {
          'gpt-4o': {
            total: 3,
            input: 1.8,
            output: 1.2,
            tokens: { input: 30, output: 15, total: 45 },
          },
        },
      }),
      [
        { category: 'fixed', description: 'execution_fee', cost: '0.005' },
        { category: 'model', description: 'gpt-4o', cost: '1' },
      ]
    )

    expect(recordUsage).toHaveBeenCalledTimes(1)
    const entries = lastEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toEqual(
      expect.objectContaining({ category: 'model', description: 'gpt-4o', cost: 2 })
    )
  })

  test('does not derive an actor payer when workspace billing context is missing', async () => {
    mockDb([])

    const recorded = await (logger as any).recordExecutionUsage(
      'workflow-1',
      costSummary(),
      'api',
      'exec-1',
      'user-1'
    )

    expect(recorded.recordedIncrement).toBe(0)
    expect(recordUsage).not.toHaveBeenCalled()
  })

  test('retry with everything already billed records nothing (idempotent)', async () => {
    await run(
      costSummary({
        models: {
          'gpt-4o': {
            total: 1,
            input: 0.6,
            output: 0.4,
            tokens: { input: 10, output: 5, total: 15 },
          },
        },
      }),
      [
        { category: 'fixed', description: 'execution_fee', cost: '0.005' },
        { category: 'model', description: 'gpt-4o', cost: '1' },
      ]
    )

    expect(recordUsage).not.toHaveBeenCalled()
  })

  test('standalone hosted-tool charge reconciles as a tool row', async () => {
    await run(costSummary({ charges: { 'Exa Search': { total: 0.02 } } }), [
      { category: 'fixed', description: 'execution_fee', cost: '0.005' },
    ])

    expect(lastEntries()).toEqual([
      expect.objectContaining({ category: 'tool', description: 'Exa Search', cost: 0.02 }),
    ])
  })

  test('two boundaries (pause then resume) bill the full run exactly once', async () => {
    const model = (total: number) => ({
      'gpt-4o': {
        input: total * 0.6,
        output: total * 0.4,
        total,
        tokens: { input: 10, output: 5, total: 15 },
      },
    })

    // Boundary 1 (pause): nothing billed yet, partial cost.
    await run(costSummary({ models: model(1) }), [])
    const firstEntries = vi.mocked(recordUsage).mock.calls[0][0].entries

    // Feed boundary 1's rows back as already-billed for boundary 2.
    const billedAfterFirst = firstEntries.map((e: any) => ({
      category: e.category,
      description: e.description,
      cost: String(e.cost),
    }))

    // Boundary 2 (resume terminal): same model, higher cumulative cost.
    await run(costSummary({ models: model(3) }), billedAfterFirst)
    const secondEntries = vi.mocked(recordUsage).mock.calls[1][0].entries

    const ledgerTotal = [...firstEntries, ...secondEntries].reduce(
      (sum: number, e: any) => sum + e.cost,
      0
    )
    expect(ledgerTotal).toBeCloseTo(3.005, 8) // base 0.005 once + gpt-4o 3 total
    // Base fee billed once (boundary 1 only); model increment only at boundary 2.
    expect(firstEntries.some((e: any) => e.category === 'fixed')).toBe(true)
    expect(secondEntries.some((e: any) => e.category === 'fixed')).toBe(false)
    expect(secondEntries).toEqual([
      expect.objectContaining({ category: 'model', description: 'gpt-4o', cost: 2 }),
    ])
  })

  test('eventKey is scoped by billedBefore so cross-boundary increments do not collide', async () => {
    const model = (total: number) => ({
      'gpt-4o': { input: 0, output: 0, total, tokens: { input: 0, output: 0, total: 0 } },
    })

    await run(costSummary({ models: model(1) }), [])
    const key0 = vi
      .mocked(recordUsage)
      .mock.calls[0][0].entries.find((e: any) => e.category === 'model')?.eventKey

    await run(costSummary({ models: model(3) }), [
      { category: 'fixed', description: 'execution_fee', cost: '0.005' },
      { category: 'model', description: 'gpt-4o', cost: '1' },
    ])
    const key1 = vi
      .mocked(recordUsage)
      .mock.calls[1][0].entries.find((e: any) => e.category === 'model')?.eventKey

    expect(key0).toContain('"billedBefore":"0.00000000"')
    expect(key1).toContain('"billedBefore":"1.00000000"')
    expect(key0).not.toEqual(key1)
  })

  test('a decreased cumulative cost (negative delta) records nothing for that line', async () => {
    await run(
      costSummary({
        models: {
          'gpt-4o': { input: 0, output: 0, total: 3, tokens: { input: 0, output: 0, total: 0 } },
        },
      }),
      [
        { category: 'fixed', description: 'execution_fee', cost: '0.005' },
        { category: 'model', description: 'gpt-4o', cost: '5' },
      ]
    )
    expect(recordUsage).not.toHaveBeenCalled()
  })

  test('a model introduced only post-resume is billed in full; the already-billed model is skipped', async () => {
    await run(
      costSummary({
        models: {
          'gpt-4o': { input: 0, output: 0, total: 1, tokens: { input: 0, output: 0, total: 0 } },
          'claude-3': { input: 0, output: 0, total: 2, tokens: { input: 0, output: 0, total: 0 } },
        },
      }),
      [
        { category: 'fixed', description: 'execution_fee', cost: '0.005' },
        { category: 'model', description: 'gpt-4o', cost: '1' },
      ]
    )
    expect(lastEntries()).toEqual([
      expect.objectContaining({ category: 'model', description: 'claude-3', cost: 2 }),
    ])
  })

  test('zero-cost models and charges (BYOK) are filtered out, leaving only the base fee', async () => {
    await run(
      costSummary({
        models: {
          'gpt-4o': { input: 0, output: 0, total: 0, tokens: { input: 0, output: 0, total: 0 } },
        },
        charges: { Exa: { total: 0 } },
      }),
      []
    )
    expect(lastEntries()).toEqual([
      expect.objectContaining({ category: 'fixed', description: 'execution_fee', cost: 0.005 }),
    ])
  })

  test('reconciles inside a transaction holding a per-execution advisory lock', async () => {
    await run(
      costSummary({
        models: {
          'gpt-4o': { input: 0, output: 0, total: 1, tokens: { input: 0, output: 0, total: 0 } },
        },
      }),
      []
    )

    // set_config('lock_timeout') + pg_advisory_xact_lock both run on the tx.
    expect(dbChainMockFns.execute).toHaveBeenCalledTimes(2)
    expect(recordUsage).toHaveBeenCalledTimes(1)
    // The ledger INSERT participates in the locked transaction.
    expect(vi.mocked(recordUsage).mock.calls[0][0]).toHaveProperty('tx')
  })
})
