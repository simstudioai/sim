import type { WorkflowExecutionPrincipal } from '@sim/auth/principal'
import {
  environmentUtilsMockFns,
  loggerMock,
  resetEnvironmentUtilsMock,
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
  workflowsUtilsMock,
  workflowsUtilsMockFns,
} from '@sim/testing'
import {
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { customBlockOperationsMock } from '@sim/testing/mocks/custom-block-operations.mock'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import {
  largeValueMetadataMock,
  largeValueMetadataMockFns,
} from '@sim/testing/mocks/large-value-metadata.mock'
import { maskClientMock, maskClientMockFns } from '@sim/testing/mocks/mask-client.mock'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import {
  uploadsExecutionMock,
  uploadsExecutionMockFns,
} from '@sim/testing/mocks/uploads-execution.mock'
import {
  uploadsMetadataMock,
  uploadsMetadataMockFns,
} from '@sim/testing/mocks/uploads-metadata.mock'
import { uploadsMock } from '@sim/testing/mocks/uploads.mock'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as retention from '@/lib/billing/retention'
import { ExecutionScopeDeletedError } from '@/lib/core/errors/execution-scope-deleted'
import { runWithExecutionMemoryGuard } from '@/lib/core/execution-limits/memory'
import { clearLargeValueCacheForTests } from '@/lib/execution/payloads/cache'
import type { LargeArrayManifest } from '@/lib/execution/payloads/large-array-manifest'
import type { LargeValueRef } from '@/lib/execution/payloads/large-value-ref'
import type { LoggingSession } from '@/lib/logs/execution/logging-session'
import { ExecutionSnapshot } from '@/executor/execution/snapshot'
import type { SerializableExecutionState } from '@/executor/execution/types'

const {
  mergeSubblockStateWithValuesMock,
  safeStartMock,
  safeCompleteMock,
  safeCompleteWithErrorMock,
  safeCompleteWithCancellationMock,
  safeCompleteWithPauseMock,
  hasCompletedMock,
  getPersistedCompletionStatusMock,
  getDeletedScopeMock,
  clearExecutionCancellationMock,
  buildTraceSpansMock,
  serializeWorkflowMock,
  executorExecuteMock,
  onBlockStartPersistenceMock,
  executorConstructorMock,
  findStartBlockMock,
  setResolvedSecretTraceRegistryMock,
  setTraceLargeValueAccessMock,
  setExecutionDeadlineAtMock,
  projectDisplayContentMock,
  projectDiagnosticErrorMock,
} = vi.hoisted(() => ({
  mergeSubblockStateWithValuesMock: vi.fn(),
  safeStartMock: vi.fn(),
  safeCompleteMock: vi.fn(),
  safeCompleteWithErrorMock: vi.fn(),
  safeCompleteWithCancellationMock: vi.fn(),
  safeCompleteWithPauseMock: vi.fn(),
  hasCompletedMock: vi.fn(),
  getPersistedCompletionStatusMock: vi.fn(),
  getDeletedScopeMock: vi.fn(),
  clearExecutionCancellationMock: vi.fn(),
  buildTraceSpansMock: vi.fn(),
  serializeWorkflowMock: vi.fn(),
  executorExecuteMock: vi.fn(),
  onBlockStartPersistenceMock: vi.fn(),
  executorConstructorMock: vi.fn(),
  findStartBlockMock: vi.fn(),
  setResolvedSecretTraceRegistryMock: vi.fn(),
  setTraceLargeValueAccessMock: vi.fn(),
  setExecutionDeadlineAtMock: vi.fn(),
  projectDisplayContentMock: vi.fn(),
  projectDiagnosticErrorMock: vi.fn(),
}))

const getPersonalAndWorkspaceEnvMock = environmentUtilsMockFns.mockGetPersonalAndWorkspaceEnv
const maskBatchMock = maskClientMockFns.mockMaskPIIBatchViaHttp

afterAll(resetEnvironmentUtilsMock)

const loadWorkflowFromNormalizedTablesMock =
  workflowsPersistenceUtilsMockFns.mockLoadWorkflowFromNormalizedTables
const loadDeployedWorkflowStateMock = workflowsPersistenceUtilsMockFns.mockLoadDeployedWorkflowState
const loadWorkflowDeploymentVersionStateMock =
  workflowsPersistenceUtilsMockFns.mockLoadWorkflowDeploymentVersionState
const updateWorkflowRunCountsMock = workflowsUtilsMockFns.mockUpdateWorkflowRunCounts

vi.mock('@/lib/uploads', () => uploadsMock)

vi.mock('@/lib/guardrails/mask-client', () => maskClientMock)

vi.mock('@/lib/execution/payloads/large-value-metadata', () => largeValueMetadataMock)

vi.mock('@/lib/execution/cancellation', () => ({
  clearExecutionCancellation: clearExecutionCancellationMock,
}))

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

vi.mock('@/lib/logs/execution/trace-spans/trace-spans', () => ({
  buildTraceSpans: buildTraceSpansMock,
}))

vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)

vi.mock('@/lib/workflows/custom-blocks/operations', () => customBlockOperationsMock)

vi.mock('@sim/workflow-persistence/subblocks', () => ({
  mergeSubblockStateWithValues: mergeSubblockStateWithValuesMock,
}))

vi.mock('@/lib/workflows/triggers/triggers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/workflows/triggers/triggers')>()),
  TriggerUtils: {
    findStartBlock: findStartBlockMock,
  },
}))

vi.mock('@/lib/workflows/utils', () => workflowsUtilsMock)

vi.mock('@/executor', () => ({
  Executor: class {
    constructor(args: unknown) {
      executorConstructorMock(args)
      // eslint-disable-next-line no-constructor-return -- returning the instance overrides `new Executor(...)` so consumers get the mocked methods
      return {
        execute: executorExecuteMock,
        executeFromBlock: executorExecuteMock,
      }
    }
  },
}))

vi.mock('@/lib/uploads/contexts/execution', () => uploadsExecutionMock)

vi.mock('@/lib/uploads/server/metadata', () => uploadsMetadataMock)
vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)

vi.mock('@/serializer', () => ({
  Serializer: class {
    serializeWorkflow = serializeWorkflowMock
  },
}))

import {
  executeWorkflowCore,
  FINALIZED_EXECUTION_ID_TTL_MS,
  wasExecutionFinalizedByCore,
} from '@/lib/workflows/executor/execution-core'

const uploadWorkflowInputMock = uploadsExecutionMockFns.mockUploadExecutionFile
largeValueMetadataMockFns.mockRegisterLargeValueOwner.mockResolvedValue(true)

const decryptSecretMock = encryptionMockFns.mockDecryptSecret
const downloadFileMock = storageServiceMockFns.mockDownloadFile
const uploadFileMock = storageServiceMockFns.mockUploadFile
const storedFileByKeyMock = uploadsMetadataMockFns.mockGetFileMetadataByKey
const presignStoredFileMock = storageServiceMockFns.mockGeneratePresignedDownloadUrl

const executionCoreLoggerCallIndex = loggerMock.createLogger.mock.calls.findIndex(
  ([name]) => name === 'ExecutionCore'
)
const executionCoreLogger =
  loggerMock.createLogger.mock.results[executionCoreLoggerCallIndex]?.value
if (!executionCoreLogger) throw new Error('ExecutionCore logger mock was not initialized')

describe('executeWorkflowCore terminal finalization sequencing', () => {
  const loggingSession = {
    safeStart: safeStartMock,
    safeComplete: safeCompleteMock,
    safeCompleteWithError: safeCompleteWithErrorMock,
    safeCompleteWithCancellation: safeCompleteWithCancellationMock,
    safeCompleteWithPause: safeCompleteWithPauseMock,
    hasCompleted: hasCompletedMock,
    getPersistedCompletionStatus: getPersistedCompletionStatusMock,
    getDeletedScope: getDeletedScopeMock,
    getTriggerType: () => 'manual',
    onBlockStart: onBlockStartPersistenceMock,
    onBlockComplete: vi.fn(),
    projectDisplayContent: projectDisplayContentMock,
    projectDiagnosticError: projectDiagnosticErrorMock,
    setResolvedSecretTraceRegistry: setResolvedSecretTraceRegistryMock,
    setTraceLargeValueAccess: setTraceLargeValueAccessMock,
    setExecutionDeadlineAt: setExecutionDeadlineAtMock,
    setPostExecutionPromise: vi.fn(),
    waitForPostExecution: vi.fn().mockResolvedValue(undefined),
  }

  const createSnapshot = () => ({
    metadata: {
      requestId: 'req-1',
      workflowId: 'workflow-1',
      userId: 'user-1',
      workflowUserId: 'workflow-owner',
      workspaceId: 'workspace-1',
      principal: createSessionPrincipal(),
      triggerType: 'api',
      executionId: 'execution-1',
      triggerBlockId: undefined,
      useDraftState: true,
      isClientSession: false,
      enforceCredentialAccess: false,
      startTime: new Date().toISOString(),
    },
    workflow: { version: '1.0', blocks: [], connections: [], loops: {}, parallels: {} },
    input: { hello: 'world' },
    workflowVariables: {},
    selectedOutputs: [],
    state: undefined,
  })

  beforeEach(() => {
    vi.useRealTimers()

    loadWorkflowFromNormalizedTablesMock.mockResolvedValue({
      blocks: {
        'start-block': {
          id: 'start-block',
          type: 'start_trigger',
          subBlocks: {},
          name: 'Start',
        },
      },
      edges: [],
      loops: {},
      parallels: {},
    })

    loadDeployedWorkflowStateMock.mockResolvedValue({
      blocks: {},
      edges: [],
      loops: {},
      parallels: {},
      deploymentVersionId: 'dep-1',
    })
    loadWorkflowDeploymentVersionStateMock.mockResolvedValue({
      blocks: {},
      edges: [],
      loops: {},
      parallels: {},
      deploymentVersionId: 'dep-historical',
    })

    getPersonalAndWorkspaceEnvMock.mockResolvedValue({
      personalEncrypted: {},
      workspaceEncrypted: {},
      personalDecrypted: {},
      workspaceDecrypted: {},
    })

    mergeSubblockStateWithValuesMock.mockImplementation((blocks) => blocks)
    serializeWorkflowMock.mockReturnValue({ blocks: [], loops: {}, parallels: {} })
    buildTraceSpansMock.mockReturnValue({ traceSpans: [{ id: 'span-1' }], totalDuration: 123 })
    findStartBlockMock.mockReturnValue({
      blockId: 'start-block',
      block: { type: 'start_trigger' },
      path: ['start-block'],
    })
    safeStartMock.mockResolvedValue(true)
    safeCompleteMock.mockResolvedValue(undefined)
    safeCompleteWithErrorMock.mockResolvedValue(undefined)
    safeCompleteWithCancellationMock.mockResolvedValue(undefined)
    safeCompleteWithPauseMock.mockResolvedValue(undefined)
    hasCompletedMock.mockReturnValue(true)
    getPersistedCompletionStatusMock.mockReturnValue('pending')
    getDeletedScopeMock.mockReturnValue(null)
    onBlockStartPersistenceMock.mockResolvedValue(undefined)
    projectDisplayContentMock.mockImplementation(async (content) => content)
    projectDiagnosticErrorMock.mockImplementation(
      (_error: unknown, details: Record<string, unknown> = {}) => details
    )
    updateWorkflowRunCountsMock.mockResolvedValue(undefined)
    clearExecutionCancellationMock.mockResolvedValue(undefined)
    decryptSecretMock.mockImplementation(async (encryptedValue: string) => ({
      decrypted:
        encryptedValue === 'webhook-ciphertext'
          ? 'webhook-secret-value'
          : encryptedValue === 'old-secret-ciphertext'
            ? 'old-secret-value'
            : encryptedValue,
    }))
  })

  it.each([true, false])(
    'normalizes files once before downstream execution for client session %s',
    async (isClientSession) => {
      const file = {
        id: 'uploaded',
        name: 'input.txt',
        size: 3,
        type: 'text/plain',
        key: 'execution/key',
        url: 'https://fresh.example.com/input.txt',
      }
      uploadWorkflowInputMock.mockResolvedValue(file)
      serializeWorkflowMock.mockReturnValue({
        blocks: [
          {
            id: 'start-block',
            metadata: { id: 'start_trigger' },
            config: { params: { inputFormat: [{ name: 'documents', type: 'file[]' }] } },
          },
        ],
        loops: {},
        parallels: {},
      })
      executorExecuteMock.mockResolvedValue({
        success: true,
        status: 'completed',
        output: {},
        logs: [],
      })
      const snapshot = createSnapshot()
      const input = {
        documents: [{ type: 'file', name: 'input.txt', data: 'data:text/plain;base64,YWJj' }],
        count: 7,
        config: { enabled: false, key: 'execution/not-granted' },
        items: [1, 'two'],
      }
      await executeWorkflowCore({
        snapshot: {
          ...snapshot,
          metadata: { ...snapshot.metadata, isClientSession, triggerBlockId: 'start-block' },
          input,
        } as unknown as ExecutionSnapshot,
        callbacks: {},
        loggingSession: loggingSession as unknown as LoggingSession,
      })
      expect(uploadWorkflowInputMock).toHaveBeenCalledTimes(1)
      expect(executorConstructorMock.mock.calls[0]?.[0]?.contextExtensions?.fileKeys).toEqual([
        file.key,
      ])
      expect(executorConstructorMock.mock.calls[0]?.[0]?.workflowInput).toEqual({
        ...input,
        documents: [file],
      })
    }
  )

  it.each([
    {
      name: 'rejects for an anonymous public API caller',
      principal: {
        kind: 'system',
        serviceId: 'public_api',
        workspaceId: '22222222-2222-4222-8222-222222222222',
        workflowId: 'workflow-1',
      },
      granted: false,
    },
    {
      name: 'resolves and grants for a workspace member',
      principal: createSessionPrincipal(),
      granted: true,
    },
  ] satisfies Array<{ name: string; principal: WorkflowExecutionPrincipal; granted: boolean }>)(
    "a prior run's stored file reference $name",
    async ({ principal, granted }) => {
      const workspaceId = '22222222-2222-4222-8222-222222222222'
      const key = `execution/${workspaceId}/other-workflow/old-run/secret.txt`
      storedFileByKeyMock.mockResolvedValue({
        id: 'secret',
        key,
        workspaceId,
        context: 'execution',
        originalName: 'secret.txt',
        contentType: 'text/plain',
        sizeBytes: 6,
        deletedAt: null,
      })
      presignStoredFileMock.mockResolvedValue('https://signed.example.com/secret.txt')
      serializeWorkflowMock.mockReturnValue({
        blocks: [
          {
            id: 'start-block',
            metadata: { id: 'start_trigger' },
            config: { params: { inputFormat: [{ name: 'documents', type: 'file[]' }] } },
          },
        ],
        loops: {},
        parallels: {},
      })
      executorExecuteMock.mockResolvedValue({
        success: true,
        status: 'completed',
        output: {},
        logs: [],
      })
      const snapshot = createSnapshot()
      const execution = executeWorkflowCore({
        snapshot: {
          ...snapshot,
          metadata: {
            ...snapshot.metadata,
            workspaceId,
            principal,
            triggerBlockId: 'start-block',
          },
          input: { documents: [{ key }] },
        } as unknown as ExecutionSnapshot,
        callbacks: {},
        loggingSession: loggingSession as unknown as LoggingSession,
      })
      if (granted) {
        await execution
        expect(executorConstructorMock.mock.calls[0]?.[0]?.contextExtensions?.fileKeys).toEqual([
          key,
        ])
      } else {
        await expect(execution).rejects.toThrow(
          'Stored file references require workspace member access'
        )
        expect(executorConstructorMock).not.toHaveBeenCalled()
        expect(presignStoredFileMock).not.toHaveBeenCalled()
      }
    }
  )

  it.each([
    {
      name: 'personal API key manual draft execution',
      principal: createPersonalApiKeyPrincipal({ keyId: 'personal-key-1' }),
      triggerType: 'manual',
      useDraftState: true,
      expectedIsDeployedContext: false,
    },
    {
      name: 'deployed schedule background execution',
      principal: {
        kind: 'system' as const,
        serviceId: 'schedule' as const,
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
      },
      triggerType: 'schedule',
      useDraftState: false,
      expectedIsDeployedContext: true,
    },
  ])(
    'derives deployed context from canonical state for $name',
    async ({ principal, triggerType, useDraftState, expectedIsDeployedContext }) => {
      executorExecuteMock.mockResolvedValue({
        success: true,
        status: 'completed',
        output: { done: true },
        logs: [],
        metadata: { duration: 123, startTime: 'start', endTime: 'end' },
      })

      const snapshot = createSnapshot()
      await executeWorkflowCore({
        snapshot: {
          ...snapshot,
          metadata: {
            ...snapshot.metadata,
            principal,
            triggerType,
            useDraftState,
            isClientSession: false,
          },
        } as any,
        callbacks: {},
        loggingSession: loggingSession as any,
      })

      expect(executorConstructorMock.mock.calls[0]?.[0]?.contextExtensions?.isDeployedContext).toBe(
        expectedIsDeployedContext
      )
    }
  )

  it.each([
    {
      name: 'schedule',
      principal: {
        kind: 'system' as const,
        serviceId: 'schedule' as const,
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
      },
      triggerType: 'schedule',
      isPublicApiAccess: false,
    },
    {
      name: 'webhook with a verified external subject',
      principal: {
        kind: 'system' as const,
        serviceId: 'webhook' as const,
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        webhookId: 'webhook-1',
        provider: 'slack',
        subject: {
          kind: 'external_user' as const,
          provider: 'slack',
          tenantId: 'team-1',
          subjectId: 'slack-user-1',
        },
      },
      triggerType: 'webhook',
      isPublicApiAccess: false,
    },
    {
      name: 'workspace API key',
      principal: createWorkspaceApiKeyPrincipal({ keyId: 'workspace-key-1' }),
      triggerType: 'api',
      isPublicApiAccess: false,
    },
    {
      name: 'anonymous public API',
      principal: {
        kind: 'system' as const,
        serviceId: 'public_api' as const,
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
      },
      triggerType: 'api',
      isPublicApiAccess: true,
    },
  ] satisfies Array<{
    name: string
    principal: WorkflowExecutionPrincipal
    triggerType: 'api' | 'schedule' | 'webhook'
    isPublicApiAccess: boolean
  }>)(
    'preserves the exact $name principal and deployed workflow authority in executor delegation',
    async ({ principal, triggerType, isPublicApiAccess }) => {
      executorExecuteMock.mockResolvedValue({
        success: true,
        status: 'completed',
        output: { done: true },
        logs: [],
        metadata: { duration: 123, startTime: 'start', endTime: 'end' },
      })

      const snapshot = createSnapshot()
      await executeWorkflowCore({
        snapshot: {
          ...snapshot,
          metadata: {
            ...snapshot.metadata,
            userId: 'billing-actor',
            principal,
            triggerType,
            useDraftState: false,
            isPublicApiAccess,
          },
        } as any,
        callbacks: {},
        loggingSession: loggingSession as any,
      })

      const contextExtensions = executorConstructorMock.mock.calls[0]?.[0]?.contextExtensions
      expect(contextExtensions.principal).toBe(principal)
      expect(contextExtensions.executorDelegationOrigin.principal).toBe(principal)
      expect(contextExtensions.executorDelegationOrigin).toEqual({
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        principal,
        currentWorkflow: {
          workflowId: 'workflow-1',
          mode: 'deployment',
          deploymentVersionId: 'dep-1',
        },
      })
    }
  )

  it('awaits terminal completion before updating run counts and returning', async () => {
    const callOrder: string[] = []

    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: { done: true },
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })

    safeCompleteMock.mockImplementation(async () => {
      callOrder.push('safeComplete:start')
      await Promise.resolve()
      callOrder.push('safeComplete:end')
    })

    clearExecutionCancellationMock.mockImplementation(async () => {
      callOrder.push('clearCancellation')
    })

    updateWorkflowRunCountsMock.mockImplementation(async () => {
      callOrder.push('updateRunCounts')
    })

    const result = await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })

    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    expect(result.status).toBe('completed')
    expect(callOrder).toEqual([
      'safeComplete:start',
      'safeComplete:end',
      'clearCancellation',
      'updateRunCounts',
    ])
  })

  it('registers an inert resolution-scoped registry while preserving raw runtime output', async () => {
    const secret = 'sk-demo-core-7f3a91'
    const runtimeOutput = {
      keyWasResolved: true,
      echoedKey: secret,
      ordinary: 'us-east-1',
    }

    getPersonalAndWorkspaceEnvMock.mockResolvedValue({
      personalEncrypted: {},
      workspaceEncrypted: { OPENAI_API_KEY: 'encrypted' },
      personalDecrypted: {},
      workspaceDecrypted: {
        OPENAI_API_KEY: secret,
        UNREFERENCED_REGION: 'us-east-1',
      },
    })
    serializeWorkflowMock.mockReturnValue({
      blocks: [
        {
          id: 'function-1',
          config: {
            tool: 'function',
            params: { code: 'return "{{OPENAI_API_KEY}}"' },
          },
        },
      ],
      connections: [],
      loops: {},
      parallels: {},
    })
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: runtimeOutput,
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })

    const result = await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    const registry = setResolvedSecretTraceRegistryMock.mock.calls[0]?.[0]
    expect(registry.getActiveMatches()).toEqual([])
    expect(registry.recordResolved('OPENAI_API_KEY', secret)).toBe(true)
    expect(registry.getActiveMatches()).toEqual([
      { plaintext: secret, replacement: '{{OPENAI_API_KEY}}' },
    ])
    expect(result.output).toEqual(runtimeOutput)
    expect(result.output.echoedKey).toBe(secret)
    expect(safeCompleteMock).toHaveBeenCalledWith(
      expect.objectContaining({ finalOutput: runtimeOutput })
    )
  })

  it('activates trusted pre-execution provenance on the installed execution registry', async () => {
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: {},
      logs: [],
      metadata: { duration: 1, startTime: 'start', endTime: 'end' },
    })

    await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
      trustedInitialResolvedSecretTraceProvenance: {
        version: 1,
        complete: true,
        entries: [{ name: 'WEBHOOK_SECRET', encryptedValue: 'webhook-ciphertext' }],
        scope: { userId: 'workflow-owner', workspaceId: 'workspace-1' },
      },
    })
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    const registry = setResolvedSecretTraceRegistryMock.mock.calls[0]?.[0]
    expect(registry.getActiveMatches()).toEqual([
      { plaintext: 'webhook-secret-value', replacement: '{{WEBHOOK_SECRET}}' },
    ])
  })

  it('keeps configured secrets inert for a trusted legacy resume without a provenance checkpoint', async () => {
    getPersonalAndWorkspaceEnvMock.mockResolvedValue({
      personalEncrypted: {},
      workspaceEncrypted: { LEGACY_SECRET: 'old-secret-ciphertext' },
      personalDecrypted: {},
      workspaceDecrypted: { LEGACY_SECRET: 'old-secret-value' },
    })
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: { done: true },
      logs: [],
      metadata: { duration: 1, startTime: 'start', endTime: 'end' },
    })
    const resumedSnapshot = createSnapshot()
    resumedSnapshot.metadata = {
      ...resumedSnapshot.metadata,
      executionId: 'execution-resumed',
      resumeFromSnapshot: true,
      resumeTerminalNoop: true,
    } as any
    ;(resumedSnapshot as any).state = {
      blockStates: { previous: { output: { value: 'Bearer old-secret-value' } } },
      executedBlocks: ['previous'],
      blockLogs: [],
      decisions: { router: {}, condition: {} },
      completedLoops: [],
      activeExecutionPath: [],
    }

    await executeWorkflowCore({
      snapshot: resumedSnapshot as any,
      callbacks: {},
      loggingSession: loggingSession as any,
      skipLogCreation: true,
    })
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    const registry = setResolvedSecretTraceRegistryMock.mock.calls[0]?.[0]
    expect(registry.isComplete()).toBe(true)
    expect(registry.getActiveMatches()).toEqual([])
  })

  it('accepts an empty trusted legacy resume after bounded reconstruction', async () => {
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: { done: true },
      logs: [],
      metadata: { duration: 1, startTime: 'start', endTime: 'end' },
    })
    const resumedSnapshot = createSnapshot()
    resumedSnapshot.metadata = {
      ...resumedSnapshot.metadata,
      executionId: 'execution-resumed',
      resumeFromSnapshot: true,
      resumeTerminalNoop: true,
    } as any
    ;(resumedSnapshot as any).state = {
      blockStates: {},
      executedBlocks: [],
      blockLogs: [],
      decisions: { router: {}, condition: {} },
      completedLoops: [],
      activeExecutionPath: [],
    }

    await executeWorkflowCore({
      snapshot: resumedSnapshot as any,
      callbacks: {},
      loggingSession: loggingSession as any,
      skipLogCreation: true,
    })
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    const registry = setResolvedSecretTraceRegistryMock.mock.calls[0]?.[0]
    expect(registry.isComplete()).toBe(true)
    expect(registry.getActiveMatches()).toEqual([])
  })

  it('resumes a deployed run from its admitted historical version after deployment changes', async () => {
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: { done: true },
      logs: [],
      metadata: { duration: 1, startTime: 'start', endTime: 'end' },
    })
    const resumedSnapshot = createSnapshot()
    resumedSnapshot.metadata = {
      ...resumedSnapshot.metadata,
      executionId: 'execution-resumed',
      useDraftState: false,
      resumeFromSnapshot: true,
      resumeTerminalNoop: true,
      workflowStateOverride: {
        blocks: {},
        edges: [],
        loops: {},
        parallels: {},
        deploymentVersionId: 'dep-active-now',
      },
    } as any
    ;(resumedSnapshot as any).state = {
      blockStates: {},
      executedBlocks: [],
      blockLogs: [],
      decisions: { router: {}, condition: {} },
      completedLoops: [],
      activeExecutionPath: [],
    }

    await executeWorkflowCore({
      snapshot: resumedSnapshot as any,
      callbacks: {},
      loggingSession: loggingSession as any,
      skipLogCreation: true,
      resumeDeploymentVersionId: 'dep-historical',
    })

    expect(loadWorkflowDeploymentVersionStateMock).toHaveBeenCalledWith(
      'workflow-1',
      'dep-historical',
      'workspace-1'
    )
    expect(loadDeployedWorkflowStateMock).not.toHaveBeenCalled()
    expect(safeStartMock).toHaveBeenCalledWith(
      expect.objectContaining({ deploymentVersionId: 'dep-historical' })
    )
    expect(executorConstructorMock.mock.calls[0]?.[0]?.contextExtensions).toMatchObject({
      executorDelegationOrigin: {
        currentWorkflow: {
          workflowId: 'workflow-1',
          mode: 'deployment',
          deploymentVersionId: 'dep-historical',
        },
      },
    })
  })

  it('fails instead of loading the latest deployment for a deployed resume without authority', async () => {
    const resumedSnapshot = createSnapshot()
    resumedSnapshot.metadata = {
      ...resumedSnapshot.metadata,
      useDraftState: false,
      resumeFromSnapshot: true,
    } as any

    await expect(
      executeWorkflowCore({
        snapshot: resumedSnapshot as any,
        callbacks: {},
        loggingSession: loggingSession as any,
        skipLogCreation: true,
      })
    ).rejects.toThrow('Deployed resume requires its admitted deployment version')
    expect(loadDeployedWorkflowStateMock).not.toHaveBeenCalled()
    expect(loadWorkflowDeploymentVersionStateMock).not.toHaveBeenCalled()
  })

  it('rejects deployment authority on a draft resume', async () => {
    const resumedSnapshot = createSnapshot()
    resumedSnapshot.metadata = {
      ...resumedSnapshot.metadata,
      resumeFromSnapshot: true,
    } as any

    await expect(
      executeWorkflowCore({
        snapshot: resumedSnapshot as any,
        callbacks: {},
        loggingSession: loggingSession as any,
        skipLogCreation: true,
        resumeDeploymentVersionId: 'dep-historical',
      })
    ).rejects.toThrow('Draft resume cannot carry deployment version authority')
    expect(loadWorkflowFromNormalizedTablesMock).not.toHaveBeenCalled()
    expect(loadWorkflowDeploymentVersionStateMock).not.toHaveBeenCalled()
  })

  function createDraftResumeSnapshot(workflow: unknown) {
    const base = createSnapshot()
    return new ExecutionSnapshot(
      { ...base.metadata, resumeFromSnapshot: true, resumeTerminalNoop: true },
      workflow,
      {},
      {},
      []
    )
  }

  it('runs a draft resume on the graph it paused on, never the live draft', async () => {
    const pausedWorkflow = {
      version: '1.0',
      blocks: [{ id: 'paused-block' }],
      connections: [],
      loops: {},
      parallels: {},
    }
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: {},
      logs: [],
      metadata: { duration: 1, startTime: 'start', endTime: 'end' },
    })

    await executeWorkflowCore({
      snapshot: createDraftResumeSnapshot(pausedWorkflow),
      callbacks: {},
      loggingSession: loggingSession as unknown as LoggingSession,
      skipLogCreation: true,
    })

    expect(loadWorkflowFromNormalizedTablesMock).not.toHaveBeenCalled()
    expect(executorConstructorMock).toHaveBeenCalledWith(
      expect.objectContaining({ workflow: pausedWorkflow })
    )
  })

  it('fails a draft resume whose snapshot lost its paused graph', async () => {
    await expect(
      executeWorkflowCore({
        snapshot: createDraftResumeSnapshot(undefined),
        callbacks: {},
        loggingSession: loggingSession as unknown as LoggingSession,
        skipLogCreation: true,
      })
    ).rejects.toThrow('Draft resume is missing the workflow graph it paused on')
    expect(loadWorkflowFromNormalizedTablesMock).not.toHaveBeenCalled()
  })

  describe('PII redaction of restored large values', () => {
    const sourceItems = [{ email: 'alice@example.com', count: 7 }]
    const maskedItems = [{ email: '<EMAIL_ADDRESS>', count: 7 }]
    const sourceBytes = Buffer.from(JSON.stringify(sourceItems))

    function createManifest(
      workspaceId = 'workspace-1',
      workflowId = 'workflow-1',
      executionId = 'source-execution'
    ): LargeArrayManifest {
      const ref: LargeValueRef = {
        __simLargeValueRef: true,
        version: 1,
        id: 'lv_123456789012',
        kind: 'array',
        size: sourceBytes.length,
        executionId,
        key: `execution/${workspaceId}/${workflowId}/${executionId}/large-value-lv_123456789012.json`,
      }
      return {
        __simLargeArrayManifest: true,
        version: 2,
        kind: 'array',
        totalCount: 1,
        chunkCount: 1,
        byteSize: sourceBytes.length,
        chunks: [{ ref, count: 1, byteSize: sourceBytes.length }],
        preview: sourceItems,
      }
    }

    function createRestoredState(manifest: LargeArrayManifest): SerializableExecutionState {
      return {
        blockStates: { previous: { output: { result: manifest } } },
        executedBlocks: ['previous'],
        blockLogs: [],
        decisions: { router: {}, condition: {} },
        completedLoops: [],
        activeExecutionPath: [],
        pendingQueue: [],
        trustedLargeValueAccess: { executionIds: [], largeValueKeys: [], fileKeys: [] },
      }
    }

    function createPiiSnapshot(state?: SerializableExecutionState, input: unknown = {}) {
      const base = createSnapshot()
      return new ExecutionSnapshot(
        { ...base.metadata, resumeFromSnapshot: state !== undefined },
        base.workflow,
        input,
        {},
        [],
        state
      )
    }

    beforeEach(() => {
      clearLargeValueCacheForTests()
      vi.spyOn(retention, 'resolveEffectivePiiRedaction').mockReturnValue({
        ...retention.DEFAULT_PII_REDACTION,
        input: {
          enabled: true,
          entityTypes: ['EMAIL_ADDRESS'],
          language: 'en',
          customPatterns: [],
        },
        blockOutputs: {
          enabled: true,
          entityTypes: ['EMAIL_ADDRESS'],
          language: 'en',
          customPatterns: [],
        },
      })
      downloadFileMock.mockResolvedValue(sourceBytes)
      uploadFileMock.mockImplementation(async ({ customKey }: { customKey: string }) => ({
        key: customKey,
      }))
      maskBatchMock.mockImplementation(async (texts: string[]) => ({
        masked: texts.map((text) => text.replaceAll('alice@example.com', '<EMAIL_ADDRESS>')),
        scrubbedCount: 0,
      }))
      executorExecuteMock.mockResolvedValue({
        success: true,
        status: 'completed',
        output: { done: true },
        logs: [],
        metadata: { duration: 1, startTime: 'start', endTime: 'end' },
      })
    })

    afterEach(() => {
      clearLargeValueCacheForTests()
    })

    it.each([
      'source execution',
      'trusted key',
      'resume',
      'child workflow resume',
      'input',
    ] as const)(
      'masks cached manifest content with %s access and stores it under the new execution',
      async (mode) => {
        const isChildResume = mode === 'child workflow resume'
        const isResume = mode === 'resume' || isChildResume
        const manifest = createManifest(
          'workspace-1',
          isChildResume ? 'child-workflow' : 'workflow-1'
        )
        const state = createRestoredState(manifest)
        if (isChildResume)
          state.trustedLargeValueAccess = {
            executionIds: ['source-execution'],
            largeValueKeys: [],
            fileKeys: [],
          }
        if (mode === 'trusted key')
          state.trustedLargeValueAccess!.largeValueKeys = [manifest.chunks[0].ref.key!]
        const snapshot = createPiiSnapshot(
          isResume ? state : undefined,
          mode === 'input' ? { result: manifest } : {}
        )
        if (mode === 'input') snapshot.metadata.largeValueExecutionIds = ['source-execution']
        const result = await executeWorkflowCore({
          snapshot,
          callbacks: {},
          loggingSession: loggingSession as unknown as LoggingSession,
          ...(isResume || mode === 'input'
            ? {}
            : {
                runFromBlock: {
                  startBlockId: 'start-block',
                  sourceSnapshot: state,
                  sourceExecutionId:
                    mode === 'trusted key' ? 'intermediate-execution' : 'source-execution',
                },
              }),
        })
        await loggingSession.setPostExecutionPromise.mock.calls[0][0]
        expect(result.success).toBe(true)
        expect(executorExecuteMock).toHaveBeenCalledOnce()
        expect(downloadFileMock).toHaveBeenCalledWith(
          expect.objectContaining({ key: manifest.chunks[0].ref.key, maxBytes: sourceBytes.length })
        )
        expect(uploadFileMock).toHaveBeenCalledWith(
          expect.objectContaining({
            customKey: expect.stringContaining('execution/workspace-1/workflow-1/execution-1/'),
            file: Buffer.from(JSON.stringify(maskedItems)),
          })
        )
        if (mode !== 'input')
          expect(state.blockStates.previous.output).toMatchObject({
            result: { preview: maskedItems },
          })
      }
    )

    it('logs the redacted input of a run that fails after its input stage, before it runs', async () => {
      const state = createRestoredState(createManifest())
      state.blockStates = {
        previous: {
          output: { result: 'restored alice@example.com' },
          executed: true,
          executionTime: 0,
        },
      }
      maskBatchMock
        .mockImplementationOnce(async (texts: string[]) => ({
          masked: texts.map((text) => text.replaceAll('alice@example.com', '<EMAIL_ADDRESS>')),
          scrubbedCount: 0,
        }))
        .mockRejectedValue(new Error('PII service unavailable'))

      await expect(
        executeWorkflowCore({
          snapshot: createPiiSnapshot(state, { email: 'alice@example.com' }),
          callbacks: {},
          loggingSession: loggingSession as unknown as LoggingSession,
        })
      ).rejects.toThrow()

      expect(executorExecuteMock).not.toHaveBeenCalled()
      expect(safeCompleteWithErrorMock).toHaveBeenCalledOnce()
      expect(safeCompleteWithErrorMock.mock.calls[0]?.[0]?.workflowInput).toEqual({
        email: '<EMAIL_ADDRESS>',
      })
    })

    it.each([
      ['another workspace', 'workspace-2', 'source-execution'],
      ['an unauthorized execution', 'workspace-1', 'unrelated-execution'],
    ])(
      'refuses cached manifest content from %s before reading storage',
      async (_, workspaceId, executionId) => {
        const state = createRestoredState(createManifest(workspaceId, 'workflow-1', executionId))
        await expect(
          executeWorkflowCore({
            snapshot: createPiiSnapshot(),
            callbacks: {},
            loggingSession: loggingSession as unknown as LoggingSession,
            runFromBlock: {
              startBlockId: 'start-block',
              sourceExecutionId: 'source-execution',
              sourceSnapshot: state,
            },
          })
        ).rejects.toThrow('Large execution value is not available in this execution.')
        expect(downloadFileMock).not.toHaveBeenCalled()
        expect(uploadFileMock).not.toHaveBeenCalled()
        expect(executorExecuteMock).not.toHaveBeenCalled()
      }
    )
  })

  it('marks inherited client run-from-block provenance incomplete', async () => {
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: { done: true },
      logs: [],
      metadata: { duration: 1, startTime: 'start', endTime: 'end' },
    })

    await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
      runFromBlock: {
        startBlockId: 'start-block',
        sourceSnapshot: {
          blockStates: { previous: { output: { value: 'cached' } } },
          executedBlocks: ['previous'],
          blockLogs: [],
          decisions: { router: {}, condition: {} },
          completedLoops: [],
          activeExecutionPath: [],
          resolvedSecretTraceProvenance: {
            version: 1,
            complete: true,
            entries: [{ name: 'FORGED_SECRET', encryptedValue: 'old-secret-ciphertext' }],
            scope: { userId: 'workflow-owner', workspaceId: 'workspace-1' },
          },
        },
      },
    })
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    const registry = setResolvedSecretTraceRegistryMock.mock.calls[0]?.[0]
    expect(registry.isComplete()).toBe(false)
    expect(registry.getActiveMatches()).toEqual([])
  })

  it('restores provenance from a server-loaded run-from-block execution', async () => {
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: { done: true },
      logs: [],
      metadata: { duration: 1, startTime: 'start', endTime: 'end' },
    })

    await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
      runFromBlock: {
        startBlockId: 'start-block',
        sourceExecutionId: 'source-execution',
        sourceSnapshot: {
          blockStates: { previous: { output: { value: 'cached' } } },
          executedBlocks: ['previous'],
          blockLogs: [],
          decisions: { router: {}, condition: {} },
          completedLoops: [],
          activeExecutionPath: [],
          resolvedSecretTraceProvenance: {
            version: 1,
            complete: true,
            entries: [{ name: 'RESTORED_SECRET', encryptedValue: 'old-secret-ciphertext' }],
            scope: { userId: 'workflow-owner', workspaceId: 'workspace-1' },
          },
        },
      },
    })
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    const registry = setResolvedSecretTraceRegistryMock.mock.calls[0]?.[0]
    expect(registry.isComplete()).toBe(true)
    expect(registry.getActiveMatches()).toEqual([
      { plaintext: 'old-secret-value', replacement: '{{RESTORED_SECRET}}' },
    ])
  })

  it.each([
    {
      scenario: 'rotation',
      workspaceEncrypted: { ROTATED_SECRET: 'new-secret-ciphertext' },
      workspaceDecrypted: { ROTATED_SECRET: 'new-secret-value' },
    },
    {
      scenario: 'deletion',
      workspaceEncrypted: {},
      workspaceDecrypted: {},
    },
  ])(
    'preserves pre-pause secret provenance after $scenario',
    async ({ workspaceEncrypted, workspaceDecrypted }) => {
      getPersonalAndWorkspaceEnvMock.mockResolvedValue({
        personalEncrypted: {},
        workspaceEncrypted,
        personalDecrypted: {},
        workspaceDecrypted,
      })
      executorExecuteMock.mockResolvedValue({
        success: true,
        status: 'completed',
        output: { done: true },
        logs: [],
        metadata: { duration: 1, startTime: 'start', endTime: 'end' },
      })
      const resumedSnapshot = createSnapshot()
      resumedSnapshot.metadata = {
        ...resumedSnapshot.metadata,
        executionId: 'execution-resumed',
        resumeFromSnapshot: true,
        resumeTerminalNoop: true,
      } as any
      ;(resumedSnapshot as any).state = {
        blockStates: {},
        executedBlocks: [],
        blockLogs: [],
        decisions: { router: {}, condition: {} },
        completedLoops: [],
        activeExecutionPath: [],
        resolvedSecretTraceProvenance: {
          version: 1,
          complete: true,
          entries: [{ name: 'ROTATED_SECRET', encryptedValue: 'old-secret-ciphertext' }],
          scope: { userId: 'workflow-owner', workspaceId: 'workspace-1' },
        },
      }

      await executeWorkflowCore({
        snapshot: resumedSnapshot as any,
        callbacks: {},
        loggingSession: loggingSession as any,
        skipLogCreation: true,
      })
      await loggingSession.setPostExecutionPromise.mock.calls[0][0]

      const registry = setResolvedSecretTraceRegistryMock.mock.calls[0]?.[0]
      expect(registry.isComplete()).toBe(true)
      expect(registry.getActiveMatches()).toEqual([
        { plaintext: 'old-secret-value', replacement: '{{ROTATED_SECRET}}' },
      ])
    }
  )

  it('awaits delivery acknowledgment before recording workflow success', async () => {
    const result = {
      success: true,
      status: 'completed',
      output: { content: 'Complete answer' },
      logs: [],
    }
    executorExecuteMock.mockResolvedValue(result)
    let release: (() => void) | undefined
    const acknowledgment = new Promise<void>((resolve) => {
      release = resolve
    })
    const finalizeDelivery = vi.fn(async () => {
      await acknowledgment
    })
    const execution = executeWorkflowCore({
      snapshot: createSnapshot(),
      callbacks: {},
      loggingSession: loggingSession as Parameters<typeof executeWorkflowCore>[0]['loggingSession'],
      finalizeDelivery,
    })
    await vi.waitFor(() => expect(finalizeDelivery).toHaveBeenCalledWith(result))
    expect(safeCompleteMock).not.toHaveBeenCalled()
    release?.()
    await execution
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]
    expect(safeCompleteMock).toHaveBeenCalledTimes(1)
  })

  it('records a delivery failure with the generated output instead of a successful workflow receipt', async () => {
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: { content: 'Generated answer' },
      logs: [],
    })
    const deliveryError = new Error('Slack append acknowledgment was lost')
    await expect(
      executeWorkflowCore({
        snapshot: createSnapshot(),
        callbacks: {},
        loggingSession: loggingSession as Parameters<
          typeof executeWorkflowCore
        >[0]['loggingSession'],
        finalizeDelivery: async () => {
          throw deliveryError
        },
      })
    ).rejects.toBe(deliveryError)
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]
    expect(safeCompleteMock).not.toHaveBeenCalled()
    expect(safeCompleteWithErrorMock).toHaveBeenCalledTimes(1)
    expect(deliveryError).toHaveProperty('executionResult.output.content', 'Generated answer')
    expect(executorExecuteMock).toHaveBeenCalledTimes(1)
  })

  it('awaits wrapped lifecycle persistence before terminal finalization returns', async () => {
    let releaseBlockStart: (() => void) | undefined
    const blockStartPromise = new Promise<void>((resolve) => {
      releaseBlockStart = resolve
    })
    const callOrder: string[] = []

    onBlockStartPersistenceMock.mockImplementation(async () => {
      callOrder.push('persist:start')
      await blockStartPromise
      callOrder.push('persist:end')
    })

    safeCompleteMock.mockImplementation(async () => {
      callOrder.push('safeComplete')
    })

    executorExecuteMock.mockImplementation(async () => {
      const contextExtensions = executorConstructorMock.mock.calls[0]?.[0]?.contextExtensions
      const startLifecycle = contextExtensions.onBlockStart('block-1', 'Fetch', 'api', 1)
      await Promise.resolve()
      callOrder.push('executor:before-release')
      releaseBlockStart?.()
      await startLifecycle
      callOrder.push('executor:after-start')

      return {
        success: true,
        status: 'completed',
        output: { done: true },
        logs: [],
        metadata: { duration: 123, startTime: 'start', endTime: 'end' },
      }
    })

    await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })

    expect(callOrder).toEqual([
      'persist:start',
      'executor:before-release',
      'persist:end',
      'executor:after-start',
      'safeComplete',
    ])
  })

  it('awaits fire-and-forget block callbacks before returning terminal result', async () => {
    let releaseBlockComplete: (() => void) | undefined
    let markCallbackStarted: (() => void) | undefined
    const blockCompletePromise = new Promise<void>((resolve) => {
      releaseBlockComplete = resolve
    })
    const callbackStartedPromise = new Promise<void>((resolve) => {
      markCallbackStarted = resolve
    })
    const callOrder: string[] = []
    let hasReturned = false

    executorExecuteMock.mockImplementation(async () => {
      const contextExtensions = executorConstructorMock.mock.calls[0]?.[0]?.contextExtensions
      void contextExtensions.onBlockComplete('block-1', 'Fetch', 'api', {
        input: {},
        output: { done: true },
        executionTime: 10,
        startedAt: new Date().toISOString(),
        executionOrder: 1,
        endedAt: new Date().toISOString(),
      })
      callOrder.push('executor:return')

      return {
        success: true,
        status: 'completed',
        output: { done: true },
        logs: [],
        metadata: { duration: 123, startTime: 'start', endTime: 'end' },
      }
    })

    const executionPromise = executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {
        onBlockComplete: async () => {
          callOrder.push('callback:start')
          markCallbackStarted?.()
          await blockCompletePromise
          callOrder.push('callback:end')
        },
      },
      loggingSession: loggingSession as any,
    }).then((result) => {
      hasReturned = true
      callOrder.push('core:return')
      return result
    })

    await callbackStartedPromise

    expect(callOrder).toEqual(['executor:return', 'callback:start'])
    expect(hasReturned).toBe(false)

    releaseBlockComplete?.()
    const result = await executionPromise

    expect(result.status).toBe('completed')
    expect(callOrder).toEqual(['executor:return', 'callback:start', 'callback:end', 'core:return'])
  })

  it('preserves successful execution when success finalization throws', async () => {
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: { done: true },
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })

    const completionError = new Error('completion failed')
    safeCompleteMock.mockRejectedValue(completionError)

    const result = await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })

    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    expect(result.status).toBe('completed')
    expect(clearExecutionCancellationMock).not.toHaveBeenCalled()
    expect(updateWorkflowRunCountsMock).toHaveBeenCalledWith('workflow-1')
  })

  it('retains cancellation intent when completion does not persist a terminal row', async () => {
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: { done: true },
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })
    hasCompletedMock.mockReturnValue(false)

    const result = await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })

    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    expect(result.status).toBe('completed')
    expect(safeCompleteMock).toHaveBeenCalledTimes(1)
    expect(clearExecutionCancellationMock).not.toHaveBeenCalled()
  })

  it('routes cancelled executions through safeCompleteWithCancellation', async () => {
    const executionState = {
      blockStates: { 'function-1': { output: { result: 'raw-secret-value' } } },
    }
    executorExecuteMock.mockResolvedValue({
      success: false,
      status: 'cancelled',
      output: {},
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
      executionState,
    })

    const result = await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })

    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    expect(result.status).toBe('cancelled')
    expect(safeCompleteWithCancellationMock).toHaveBeenCalledTimes(1)
    expect(safeCompleteWithCancellationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        totalDurationMs: 123,
        traceSpans: [{ id: 'span-1' }],
        workflowInput: { hello: 'world' },
        executionState,
      })
    )
    expect(safeCompleteMock).not.toHaveBeenCalled()
    expect(safeCompleteWithPauseMock).not.toHaveBeenCalled()
    expect(updateWorkflowRunCountsMock).toHaveBeenCalledWith('workflow-1')
    expect(clearExecutionCancellationMock).toHaveBeenCalledWith('execution-1')
  })

  it('finalizes a cooperative timeout as failed without using cancellation finalization', async () => {
    const executionState = {
      blockStates: { 'function-1': { output: { partial: true } } },
    }
    const timeoutController = new AbortController()
    timeoutController.abort(new DOMException('timeout', 'AbortError'))
    executorExecuteMock.mockResolvedValue({
      success: false,
      status: 'cancelled',
      output: {},
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
      executionState,
    })

    const result = await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
      abortSignal: timeoutController.signal,
    })
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    expect(result.status).toBe('cancelled')
    expect(safeCompleteWithErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        error: { message: 'Execution timed out' },
        totalDurationMs: 123,
        traceSpans: [{ id: 'span-1' }],
        workflowInput: { hello: 'world' },
        executionState,
      })
    )
    expect(safeCompleteWithCancellationMock).not.toHaveBeenCalled()
    expect(clearExecutionCancellationMock).toHaveBeenCalledWith('execution-1')
  })

  it('finalizes a run the memory guard stopped as failed with the memory error', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let rssBytes = 0
    executorExecuteMock.mockResolvedValue({
      success: false,
      status: 'cancelled',
      output: {},
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })

    const result = await runWithExecutionMemoryGuard(
      4 * 1024 ** 3,
      undefined,
      async (signal) => {
        rssBytes = 3.8 * 1024 ** 3
        vi.advanceTimersByTime(5_000)
        return executeWorkflowCore({
          snapshot: createSnapshot() as unknown as ExecutionSnapshot,
          callbacks: {},
          loggingSession: loggingSession as unknown as LoggingSession,
          abortSignal: signal,
        })
      },
      () => ({ rssBytes, heapUsedBytes: 0, heapLimitBytes: 4 * 1024 ** 3 })
    )
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    expect(result.status).toBe('cancelled')
    expect(safeCompleteWithErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        error: { message: 'This run used too much memory and was stopped' },
      })
    )
    expect(safeCompleteWithCancellationMock).not.toHaveBeenCalled()
  })

  /**
   * The population `runCount` actually counts: every settled run. A workflow
   * whose only runs failed used to list `runCount: 0, lastRunAt: null`, which
   * reads as "never ran". Cancelled runs are pinned above; paused runs are
   * pinned below as the one outcome that is not yet settled.
   */
  it('counts a failed run, awaited from the finalization path', async () => {
    executorExecuteMock.mockResolvedValue({
      success: false,
      status: 'failed',
      output: {},
      logs: [],
      error: 'block threw',
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })

    await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })

    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    expect(updateWorkflowRunCountsMock).toHaveBeenCalledWith('workflow-1')
  })

  it('stops before running any block when the start finds the workspace deleted', async () => {
    safeStartMock.mockResolvedValue(false)
    getDeletedScopeMock.mockReturnValue('workspace')

    const thrown = await executeWorkflowCore({
      snapshot: createSnapshot() as unknown as ExecutionSnapshot,
      callbacks: {},
      loggingSession: loggingSession as unknown as LoggingSession,
    }).catch((error: unknown) => error)
    await loggingSession.setPostExecutionPromise.mock.calls[0]?.[0]

    expect(thrown).toBeInstanceOf(ExecutionScopeDeletedError)
    expect(executorConstructorMock).not.toHaveBeenCalled()
    expect(executorExecuteMock).not.toHaveBeenCalled()
    expect(safeCompleteWithErrorMock).not.toHaveBeenCalled()
    expect(updateWorkflowRunCountsMock).not.toHaveBeenCalled()
  })

  it('still runs the workflow when its log start fails for any other reason', async () => {
    safeStartMock.mockResolvedValue(false)
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: {},
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })

    const result = await executeWorkflowCore({
      snapshot: createSnapshot() as unknown as ExecutionSnapshot,
      callbacks: {},
      loggingSession: loggingSession as unknown as LoggingSession,
    })
    await loggingSession.setPostExecutionPromise.mock.calls[0]?.[0]

    expect(result.status).toBe('completed')
    expect(executorExecuteMock).toHaveBeenCalledTimes(1)
    expect(updateWorkflowRunCountsMock).toHaveBeenCalledWith('workflow-1')
  })

  it('skips the run count of a run whose workspace was deleted while it ran', async () => {
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: {},
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })
    safeCompleteMock.mockImplementation(async () => {
      getDeletedScopeMock.mockReturnValue('workspace')
    })
    hasCompletedMock.mockReturnValue(false)

    await executeWorkflowCore({
      snapshot: createSnapshot() as unknown as ExecutionSnapshot,
      callbacks: {},
      loggingSession: loggingSession as unknown as LoggingSession,
    })
    await loggingSession.setPostExecutionPromise.mock.calls[0]?.[0]

    expect(safeCompleteMock).toHaveBeenCalledTimes(1)
    expect(updateWorkflowRunCountsMock).not.toHaveBeenCalled()
  })

  it('routes paused executions through safeCompleteWithPause', async () => {
    const executionState = {
      blockStates: { 'function-1': { output: { result: 'raw-secret-value' } } },
    }
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'paused',
      output: {},
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
      executionState,
    })

    const result = await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })

    expect(result.status).toBe('paused')
    expect(safeCompleteWithPauseMock).toHaveBeenCalledTimes(1)
    expect(safeCompleteWithPauseMock).toHaveBeenCalledWith(
      expect.objectContaining({
        totalDurationMs: 123,
        traceSpans: [{ id: 'span-1' }],
        workflowInput: { hello: 'world' },
        executionState,
      })
    )
    expect(safeCompleteMock).not.toHaveBeenCalled()
    expect(safeCompleteWithCancellationMock).not.toHaveBeenCalled()
    expect(updateWorkflowRunCountsMock).not.toHaveBeenCalled()
    expect(clearExecutionCancellationMock).not.toHaveBeenCalled()
  })

  it('still persists a pause when its trace spans cannot be built', async () => {
    buildTraceSpansMock.mockImplementation(() => {
      throw new TypeError('directChildren is not iterable')
    })
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'paused',
      output: {},
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
      executionState: { blockStates: {} },
    })

    await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    expect(safeCompleteWithPauseMock).toHaveBeenCalledWith(
      expect.objectContaining({ totalDurationMs: 123, traceSpans: [] })
    )
  })

  it('still finalizes a failed execution when its trace spans cannot be built', async () => {
    buildTraceSpansMock.mockImplementation(() => {
      throw new TypeError('directChildren is not iterable')
    })
    const error = Object.assign(new Error('block threw'), {
      executionResult: {
        success: false,
        output: {},
        logs: [],
        metadata: { duration: 55, startTime: 'start', endTime: 'end' },
      },
    })
    executorExecuteMock.mockRejectedValue(error)

    await expect(
      executeWorkflowCore({
        snapshot: createSnapshot() as any,
        callbacks: {},
        loggingSession: loggingSession as any,
      })
    ).rejects.toBe(error)
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    expect(safeCompleteWithErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({ traceSpans: [] })
    )
    expect(wasExecutionFinalizedByCore(error, 'execution-1')).toBe(true)
  })

  it('clears cancellation intent when pause finalization observes a persisted cancellation', async () => {
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'paused',
      output: {},
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })
    getPersistedCompletionStatusMock.mockReturnValue('cancelled')

    await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })
    await loggingSession.setPostExecutionPromise.mock.calls[0][0]

    expect(clearExecutionCancellationMock).toHaveBeenCalledWith('execution-1')
  })

  it('swallows wrapped block complete callback failures without blocking completion', async () => {
    const secret = 'callback-secret-7f3a91'
    const callbackError = new Error(
      `complete callback failed ${secret} __var_API_KEY __sim_code_2_binding_0`
    )
    const projectedError = 'complete callback failed {{API_KEY}} {{API_KEY}} [RUNTIME_BINDING]'
    projectDiagnosticErrorMock.mockReturnValueOnce({
      executionId: 'execution-1',
      blockId: 'block-1',
      blockType: 'api',
      error: projectedError,
    })
    executorExecuteMock.mockResolvedValue({
      success: true,
      status: 'completed',
      output: { done: true },
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })

    await executeWorkflowCore({
      snapshot: createSnapshot() as any,
      callbacks: {
        onBlockComplete: vi.fn().mockRejectedValue(callbackError),
      },
      loggingSession: loggingSession as any,
    })

    const contextExtensions = executorConstructorMock.mock.calls[0]?.[0]?.contextExtensions

    await expect(
      contextExtensions.onBlockComplete('block-1', 'Fetch', 'api', {
        output: { ok: true },
        executionTime: 1,
        startedAt: 'start',
        endedAt: 'end',
      })
    ).resolves.toBeUndefined()
    expect(projectDiagnosticErrorMock).toHaveBeenCalledWith(callbackError, {
      executionId: 'execution-1',
      blockId: 'block-1',
      blockType: 'api',
    })
    const loggerPayload = JSON.stringify(executionCoreLogger.warn.mock.calls)
    expect(loggerPayload).toContain(projectedError)
    expect(loggerPayload).not.toContain(secret)
    expect(loggerPayload).not.toContain('__var_')
    expect(loggerPayload).not.toContain('__sim_')
    expect(callbackError.message).toContain(secret)
  })

  it('finalizes errors before rethrowing and marks them as core-finalized', async () => {
    const secret = 'core-error-secret-7f3a91'
    const rawError = `engine failed ${secret} __var_API_KEY __sim_code_1_binding_0`
    const error = new Error(rawError)
    getPersonalAndWorkspaceEnvMock.mockResolvedValue({
      personalEncrypted: {},
      workspaceEncrypted: { API_KEY: 'encrypted-api-key' },
      personalDecrypted: {},
      workspaceDecrypted: { API_KEY: secret },
    })
    const executionState = {
      blockStates: { 'function-1': { output: { result: 'raw-secret-value' } } },
    }
    const executionResult = {
      success: false,
      status: 'failed',
      output: {},
      error: rawError,
      logs: [],
      metadata: { duration: 55, startTime: 'start', endTime: 'end' },
      executionState,
    }

    Object.assign(error, { executionResult })
    executorExecuteMock.mockImplementation(async () => {
      const registry =
        executorConstructorMock.mock.calls.at(-1)?.[0]?.contextExtensions
          ?.resolvedSecretTraceRegistry
      expect(registry.recordResolved('API_KEY', secret)).toBe(true)
      throw error
    })

    await expect(
      executeWorkflowCore({
        snapshot: createSnapshot() as any,
        callbacks: {},
        loggingSession: loggingSession as any,
      })
    ).rejects.toBe(error)

    expect(safeCompleteWithErrorMock).toHaveBeenCalledTimes(1)
    expect(safeCompleteWithErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({ executionState, workflowInput: { hello: 'world' } })
    )
    expect(clearExecutionCancellationMock).toHaveBeenCalledWith('execution-1')
    expect(wasExecutionFinalizedByCore(error, 'execution-1')).toBe(true)
    const loggerCalls = JSON.stringify(executionCoreLogger.error.mock.calls)
    expect(loggerCalls).toContain('{{API_KEY}}')
    expect(loggerCalls).not.toContain(secret)
    expect(loggerCalls).not.toContain('__var_')
    expect(loggerCalls).not.toContain('__sim_')
  })

  it('expires stale finalized execution ids for callers that never consume the guard', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-13T00:00:00.000Z'))

    executorExecuteMock.mockRejectedValue('engine failed')

    await expect(
      executeWorkflowCore({
        snapshot: {
          ...createSnapshot(),
          metadata: {
            ...createSnapshot().metadata,
            executionId: 'execution-stale',
          },
        } as any,
        callbacks: {},
        loggingSession: loggingSession as any,
      })
    ).rejects.toBe('engine failed')

    vi.setSystemTime(new Date(Date.now() + FINALIZED_EXECUTION_ID_TTL_MS + 1))

    await expect(
      executeWorkflowCore({
        snapshot: {
          ...createSnapshot(),
          metadata: {
            ...createSnapshot().metadata,
            executionId: 'execution-fresh',
          },
        } as any,
        callbacks: {},
        loggingSession: loggingSession as any,
      })
    ).rejects.toBe('engine failed')

    expect(wasExecutionFinalizedByCore('engine failed', 'execution-stale')).toBe(false)
    expect(wasExecutionFinalizedByCore('engine failed', 'execution-fresh')).toBe(true)
  })

  it('does not replace the original error when cancellation cleanup fails', async () => {
    const error = new Error('engine failed')
    executorExecuteMock.mockRejectedValue(error)
    clearExecutionCancellationMock.mockRejectedValue(new Error('cleanup failed'))

    await expect(
      executeWorkflowCore({
        snapshot: createSnapshot() as any,
        callbacks: {},
        loggingSession: loggingSession as any,
      })
    ).rejects.toBe(error)

    expect(safeCompleteWithErrorMock).toHaveBeenCalledTimes(1)
  })

  it('does not mark core finalization when error completion never persists a log row', async () => {
    const error = new Error('engine failed')
    executorExecuteMock.mockRejectedValue(error)
    hasCompletedMock.mockReturnValue(false)
    const snapshot = {
      ...createSnapshot(),
      metadata: {
        ...createSnapshot().metadata,
        executionId: 'execution-unfinalized',
      },
    }

    await expect(
      executeWorkflowCore({
        snapshot: snapshot as any,
        callbacks: {},
        loggingSession: loggingSession as any,
      })
    ).rejects.toBe(error)

    expect(safeCompleteWithErrorMock).toHaveBeenCalledTimes(1)
    expect(wasExecutionFinalizedByCore(error, 'execution-unfinalized')).toBe(false)
    expect(clearExecutionCancellationMock).not.toHaveBeenCalled()
  })

  it('starts a minimal log session before error completion when setup fails early', async () => {
    const envError = new Error('env lookup failed')
    getPersonalAndWorkspaceEnvMock.mockRejectedValue(envError)

    await expect(
      executeWorkflowCore({
        snapshot: createSnapshot() as any,
        callbacks: {},
        loggingSession: loggingSession as any,
      })
    ).rejects.toBe(envError)

    expect(safeStartMock).toHaveBeenCalledTimes(1)
    expect(safeStartMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        workspaceId: 'workspace-1',
        variables: {},
      })
    )
    expect(safeCompleteWithErrorMock).toHaveBeenCalledTimes(1)
    expect(safeCompleteWithErrorMock.mock.calls[0]?.[0]?.workflowInput).toBeUndefined()
    expect(wasExecutionFinalizedByCore(envError, 'execution-1')).toBe(true)
  })

  it('uses sessionUserId for env resolution when isClientSession is true', async () => {
    const snapshot = {
      ...createSnapshot(),
      metadata: {
        ...createSnapshot().metadata,
        isClientSession: true,
        sessionUserId: 'session-user',
        userId: 'session-user',
        workflowUserId: 'workflow-owner',
      },
    }

    getPersonalAndWorkspaceEnvMock.mockResolvedValue({
      personalEncrypted: {},
      workspaceEncrypted: {},
      personalDecrypted: {},
      workspaceDecrypted: {},
    })
    safeStartMock.mockResolvedValue(true)
    executorExecuteMock.mockResolvedValue({
      output: { done: true },
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })

    await executeWorkflowCore({
      snapshot: snapshot as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })

    expect(getPersonalAndWorkspaceEnvMock).toHaveBeenCalledWith('session-user', 'workspace-1')
    expect(getPersonalAndWorkspaceEnvMock).not.toHaveBeenCalledWith('workflow-owner', 'workspace-1')
  })

  it('resolves personal vars as the workflow owner and workspace vars as the actor', async () => {
    const snapshot = {
      ...createSnapshot(),
      metadata: {
        ...createSnapshot().metadata,
        isClientSession: false,
        sessionUserId: undefined,
        workflowUserId: 'workflow-owner',
        userId: 'billing-actor',
      },
    }

    getPersonalAndWorkspaceEnvMock.mockImplementation(async (userId: string) => ({
      personalEncrypted: { PERSONAL: `enc-personal-${userId}` },
      workspaceEncrypted: { WORKSPACE: `enc-workspace-${userId}` },
      personalDecrypted: { PERSONAL: `personal-${userId}` },
      workspaceDecrypted: { WORKSPACE: `workspace-${userId}` },
      personalOwners: {},
      conflicts: [],
      decryptionFailures: [],
    }))
    safeStartMock.mockResolvedValue(true)
    executorExecuteMock.mockResolvedValue({
      output: { done: true },
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })

    await executeWorkflowCore({
      snapshot: snapshot as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })

    expect(getPersonalAndWorkspaceEnvMock).toHaveBeenCalledWith('workflow-owner', 'workspace-1')
    expect(getPersonalAndWorkspaceEnvMock).toHaveBeenCalledWith('billing-actor', 'workspace-1')
    expect(executorConstructorMock.mock.calls[0]?.[0]?.envVarValues).toEqual({
      PERSONAL: 'personal-workflow-owner',
      WORKSPACE: 'workspace-billing-actor',
    })
  })

  it('resolves no personal vars and workspace vars as the billing account on a public-API run', async () => {
    const snapshot = {
      ...createSnapshot(),
      metadata: {
        ...createSnapshot().metadata,
        isClientSession: false,
        sessionUserId: undefined,
        enforceCredentialAccess: false,
        isPublicApiAccess: true,
        workflowUserId: 'workflow-owner',
        userId: 'billing-account',
      },
    }

    getPersonalAndWorkspaceEnvMock.mockImplementation(async (userId: string) => ({
      personalEncrypted: { PERSONAL: `enc-personal-${userId}` },
      workspaceEncrypted: { WORKSPACE: `enc-workspace-${userId}` },
      personalDecrypted: { PERSONAL: `personal-${userId}` },
      workspaceDecrypted: { WORKSPACE: `workspace-${userId}` },
      personalOwners: {},
      conflicts: [],
      decryptionFailures: [],
    }))
    safeStartMock.mockResolvedValue(true)
    executorExecuteMock.mockResolvedValue({
      output: { done: true },
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })

    await executeWorkflowCore({
      snapshot: snapshot as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })

    expect(getPersonalAndWorkspaceEnvMock).toHaveBeenCalledWith('billing-account', 'workspace-1')
    expect(getPersonalAndWorkspaceEnvMock).not.toHaveBeenCalledWith('workflow-owner', 'workspace-1')
    expect(executorConstructorMock.mock.calls[0]?.[0]?.envVarValues).toEqual({
      WORKSPACE: 'workspace-billing-account',
    })
  })

  it('resolves both slices as the caller when the run has an identifiable one', async () => {
    const snapshot = {
      ...createSnapshot(),
      metadata: {
        ...createSnapshot().metadata,
        isClientSession: false,
        sessionUserId: undefined,
        enforceCredentialAccess: true,
        workflowUserId: 'workflow-owner',
        userId: 'api-key-caller',
      },
    }

    getPersonalAndWorkspaceEnvMock.mockImplementation(async (userId: string) => ({
      personalEncrypted: { PERSONAL: `enc-personal-${userId}` },
      workspaceEncrypted: {},
      personalDecrypted: { PERSONAL: `personal-${userId}` },
      workspaceDecrypted: {},
      personalOwners: {},
      conflicts: [],
      decryptionFailures: [],
    }))
    safeStartMock.mockResolvedValue(true)
    executorExecuteMock.mockResolvedValue({
      output: { done: true },
      logs: [],
      metadata: { duration: 123, startTime: 'start', endTime: 'end' },
    })

    await executeWorkflowCore({
      snapshot: snapshot as any,
      callbacks: {},
      loggingSession: loggingSession as any,
    })

    expect(getPersonalAndWorkspaceEnvMock).toHaveBeenCalledWith('api-key-caller', 'workspace-1')
    expect(getPersonalAndWorkspaceEnvMock).not.toHaveBeenCalledWith('workflow-owner', 'workspace-1')
    expect(executorConstructorMock.mock.calls[0]?.[0]?.envVarValues).toEqual({
      PERSONAL: 'personal-api-key-caller',
    })
  })

  it('throws when workflowUserId is missing in server-side execution', async () => {
    const snapshot = {
      ...createSnapshot(),
      metadata: {
        ...createSnapshot().metadata,
        isClientSession: false,
        sessionUserId: undefined,
        workflowUserId: undefined,
        userId: 'billing-actor',
      },
    }

    await expect(
      executeWorkflowCore({
        snapshot: snapshot as any,
        callbacks: {},
        loggingSession: loggingSession as any,
      })
    ).rejects.toThrow('Missing workflowUserId in execution metadata')
  })
})
