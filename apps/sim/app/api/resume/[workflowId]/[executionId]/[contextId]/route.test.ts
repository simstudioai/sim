import { createWorkspaceApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import { asyncJobsMock, asyncJobsMockFns } from '@sim/testing/mocks/async-jobs.mock'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import {
  executionPreprocessingMock,
  executionPreprocessingMockFns,
} from '@sim/testing/mocks/execution-preprocessing.mock'
import {
  humanInTheLoopManagerMock,
  humanInTheLoopManagerMockFns,
} from '@sim/testing/mocks/human-in-the-loop-manager.mock'
import { idMock, idMockFns } from '@sim/testing/mocks/id.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import {
  workflowContextMock,
  workflowContextMockFns,
} from '@sim/testing/mocks/workflow-context.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspacesUtilsMock,
  workspacesUtilsMockFns,
} from '@sim/testing/mocks/workspaces-utils.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockAuthenticateApiKey } = vi.hoisted(() => ({
  mockAuthenticateApiKey: vi.fn(),
}))

vi.mock('@/lib/api-key/service', () => ({
  authenticateApiKeyFromHeader: mockAuthenticateApiKey,
  updateApiKeyLastUsed: vi.fn(),
}))

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/workflows/application/context', () => workflowContextMock)

vi.mock('@/lib/execution/preprocessing', () => executionPreprocessingMock)

vi.mock('@/lib/core/async-jobs', () => asyncJobsMock)

vi.mock('@/lib/workflows/executor/enqueue-execution', () => ({
  RESUME_EXECUTION_JOB_ID_PREFIX: 'resume-execution:',
}))

vi.mock('@sim/utils/id', () => idMock)

vi.mock('@/lib/workspaces/utils', () => workspacesUtilsMock)

vi.mock('@/lib/workflows/executor/human-in-the-loop-manager', () => humanInTheLoopManagerMock)

import { resumeWorkflowRun } from '@/lib/workflows/application/resume-run'
import { executeResumeWorkflow } from '@/lib/workflows/executor/resume-execution'
import { POST } from '@/app/api/resume/[workflowId]/[executionId]/[contextId]/route'
import { attachExecutionResult, buildBlockExecutionError } from '@/executor/utils/errors'
import type { SerializedBlock } from '@/serializer/types'

const { mockEnqueueOrStartResume, mockGetPausedExecutionSnapshot, mockStartResumeExecution } =
  humanInTheLoopManagerMockFns
const { mockGetWorkspaceBilledAccountUserId: mockGetCurrentPayer } = workspacesUtilsMockFns
const mockResolvePermission = workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission
const mockResolveRunContext = workflowContextMockFns.mockResolveActiveWorkflowRunApplicationContext

const { mockShouldExecuteInline } = asyncJobsMockFns
mockShouldExecuteInline.mockReturnValue(false)
const mockEnqueueResume = asyncJobsMockFns.mockJobQueue.enqueue
mockEnqueueResume.mockResolvedValue('resume-execution:resume-execution-1')

const mockPreprocessExecution = executionPreprocessingMockFns.mockPreprocessExecution
idMockFns.mockGenerateId.mockReturnValue('resume-preflight-1')

const WORKFLOW_ID = 'workflow-1'
const EXECUTION_ID = 'execution-1'
const CONTEXT_ID = 'context-1'
const WORKSPACE_ID = 'workspace-1'
const PERSISTED_ACTOR_ID = 'original-actor'
const WORKSPACE_BILLING_OWNER_ID = 'current-workspace-owner'
const WORKSPACE_KEY_PRINCIPAL = createWorkspaceApiKeyPrincipal({
  workspaceId: WORKSPACE_ID,
  keyId: 'workspace-key',
})

const PERSISTED_ATTRIBUTION = {
  actorUserId: PERSISTED_ACTOR_ID,
  workspaceId: WORKSPACE_ID,
  organizationId: 'organization-original',
  billedAccountUserId: 'owner-original',
  billingEntity: { type: 'organization' as const, id: 'organization-original' },
  billingPeriod: {
    start: '2026-07-01T00:00:00.000Z',
    end: '2026-08-01T00:00:00.000Z',
  },
  payerSubscription: {
    id: 'subscription-original',
    referenceId: 'organization-original',
    plan: 'team_25000',
    status: 'active',
    seats: 5,
    periodStart: '2026-07-01T00:00:00.000Z',
    periodEnd: '2026-08-01T00:00:00.000Z',
  },
}

interface PausedExecutionOverrides {
  workflowId?: string
  executionId?: string
  snapshotWorkflowId?: string
  snapshotExecutionId?: string
  snapshotWorkspaceId?: string
  snapshotActorUserId?: string
  billingAttribution?: unknown
  executionMode?: 'sync' | 'stream' | 'async'
}

function createPausedExecution(overrides: PausedExecutionOverrides = {}) {
  const billingAttribution =
    'billingAttribution' in overrides
      ? overrides.billingAttribution
      : structuredClone(PERSISTED_ATTRIBUTION)

  return {
    id: 'paused-execution-1',
    workflowId: overrides.workflowId ?? WORKFLOW_ID,
    executionId: overrides.executionId ?? EXECUTION_ID,
    executionSnapshot: {
      snapshot: JSON.stringify({
        version: 1,
        metadata: {
          requestId: 'request-original',
          workflowId: overrides.snapshotWorkflowId ?? WORKFLOW_ID,
          executionId: overrides.snapshotExecutionId ?? EXECUTION_ID,
          workspaceId: overrides.snapshotWorkspaceId ?? WORKSPACE_ID,
          userId: overrides.snapshotActorUserId ?? PERSISTED_ACTOR_ID,
          principal: {
            version: 1,
            principal: {
              kind: 'session',
              userId: overrides.snapshotActorUserId ?? PERSISTED_ACTOR_ID,
              sessionId: 'session-original',
            },
          },
          billingAttribution,
          triggerType: 'manual',
          useDraftState: false,
          startTime: '2026-07-10T00:00:00.000Z',
          executionMode: overrides.executionMode ?? 'sync',
        },
        workflow: { version: '1', blocks: [], connections: [] },
        input: {},
        workflowVariables: {},
        selectedOutputs: [],
      }),
      triggerIds: [],
    },
  }
}

function makeRequest(
  params: { workflowId: string; executionId: string; contextId: string } = {
    workflowId: WORKFLOW_ID,
    executionId: EXECUTION_ID,
    contextId: CONTEXT_ID,
  },
  body = JSON.stringify({ input: { approved: true } }),
  apiKey: string | null = 'sim_workspace_key'
) {
  return {
    request: createMockRequest({
      method: 'POST',
      url: `http://localhost/api/resume/${params.workflowId}/${params.executionId}/${params.contextId}`,
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { 'x-api-key': apiKey } : {}),
      },
      rawBody: body,
    }),
    context: createRouteContext(params),
  }
}

describe('POST /api/resume/[workflowId]/[executionId]/[contextId]', () => {
  beforeEach(() => {
    mockAuthenticateApiKey.mockResolvedValue({
      success: true,
      keyId: WORKSPACE_KEY_PRINCIPAL.keyId,
      keyType: 'workspace',
      access: 'write',
      workspaceId: WORKSPACE_ID,
    })
    mockResolvePermission.mockResolvedValue('write')
    mockResolveRunContext.mockResolvedValue({
      workflowId: WORKFLOW_ID,
      workflow: { id: WORKFLOW_ID, workspaceId: WORKSPACE_ID },
      workspaceId: WORKSPACE_ID,
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: WORKSPACE_BILLING_OWNER_ID,
      runId: EXECUTION_ID,
    })
    mockGetCurrentPayer.mockResolvedValue(WORKSPACE_BILLING_OWNER_ID)
    mockGetPausedExecutionSnapshot.mockResolvedValue(createPausedExecution())
    mockPreprocessExecution.mockResolvedValue({
      success: true,
      actorUserId: PERSISTED_ACTOR_ID,
      billingAttribution: PERSISTED_ATTRIBUTION,
      executionTimeout: { sync: 30_000, async: 300_000 },
    })
    mockEnqueueOrStartResume.mockResolvedValue({
      status: 'queued',
      resumeExecutionId: EXECUTION_ID,
      queuePosition: 1,
    })
  })

  it('returns 401 before validating malformed route input', async () => {
    mockAuthenticateApiKey.mockResolvedValueOnce({ success: false })
    const { request, context } = makeRequest(
      {
        workflowId: WORKFLOW_ID,
        executionId: '',
        contextId: '',
      },
      '{'
    )

    const response = await POST(request, context)

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: 'Unauthorized' })
    expect(mockResolveRunContext).not.toHaveBeenCalled()
    expect(mockGetPausedExecutionSnapshot).not.toHaveBeenCalled()
    expect(mockPreprocessExecution).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'session',
      apiKey: null,
      setup: () =>
        authMockFns.mockGetSession.mockResolvedValueOnce({
          user: { id: 'read-only-member' },
          session: { id: 'session-1' },
        }),
    },
    {
      name: 'personal API key',
      apiKey: 'sim_personal_key',
      setup: () =>
        mockAuthenticateApiKey.mockResolvedValue({
          success: true,
          keyId: 'personal-key',
          keyType: 'personal',
          access: 'write',
          keyName: 'Key',
          scopes: null,
          userId: 'read-only-member',
        }),
    },
  ])('refuses a resume from a read-only member over $name auth', async ({ apiKey, setup }) => {
    setup()
    mockResolvePermission.mockResolvedValue('read')
    const { request, context } = makeRequest(undefined, undefined, apiKey)

    const response = await POST(request, context)

    expect(response.status).toBe(403)
    expect(mockGetPausedExecutionSnapshot).not.toHaveBeenCalled()
    expect(mockPreprocessExecution).not.toHaveBeenCalled()
    expect(mockEnqueueOrStartResume).not.toHaveBeenCalled()
  })

  it('answers an unexpected run-context failure with a generic 500', async () => {
    mockResolveRunContext.mockRejectedValueOnce(new Error('connection terminated: db-internal'))
    const { request, context } = makeRequest()

    const response = await POST(request, context)

    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ error: 'Internal server error' })
    expect(mockEnqueueOrStartResume).not.toHaveBeenCalled()
  })

  it('reuses the persisted actor and payer snapshot for route preflight', async () => {
    const { request, context } = makeRequest()

    const response = await POST(request, context)

    expect(response.status).toBe(200)
    expect(mockGetCurrentPayer).not.toHaveBeenCalled()
    expect(mockGetPausedExecutionSnapshot).toHaveBeenCalledWith({
      workflowId: WORKFLOW_ID,
      executionId: EXECUTION_ID,
    })
    expect(mockPreprocessExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        workflowId: WORKFLOW_ID,
        userId: WORKSPACE_BILLING_OWNER_ID,
        workspaceId: WORKSPACE_ID,
        billingAttribution: PERSISTED_ATTRIBUTION,
        executionId: 'resume-preflight-1',
        skipConcurrencyReservation: true,
        logPreprocessingErrors: false,
      })
    )
    expect(mockPreprocessExecution.mock.calls[0]?.[0]).not.toHaveProperty('skipUsageLimits')
    expect(mockPreprocessExecution.mock.calls[0]?.[0]).not.toHaveProperty('reservationId')
    expect(mockEnqueueOrStartResume).toHaveBeenCalledWith({
      executionId: EXECUTION_ID,
      workflowId: WORKFLOW_ID,
      contextId: CONTEXT_ID,
      resumeInput: { approved: true },
      userId: WORKSPACE_BILLING_OWNER_ID,
      resumedBy: { subjectUserId: null },
      allowedPauseKinds: ['human'],
      allowDueTimePause: true,
    })
  })

  it('preserves the legacy async job polling response', async () => {
    mockGetPausedExecutionSnapshot.mockResolvedValueOnce(
      createPausedExecution({ executionMode: 'async' })
    )
    mockEnqueueOrStartResume.mockResolvedValueOnce({
      status: 'started',
      resumeExecutionId: 'resume-execution-1',
      resumeEntryId: 'resume-entry-1',
      pausedExecution: { id: 'paused-execution-1' },
      contextId: CONTEXT_ID,
      resumeInput: { approved: true },
      userId: WORKSPACE_BILLING_OWNER_ID,
    })
    const { request, context } = makeRequest()

    const response = await POST(request, context)

    expect(response.status).toBe(202)
    await expect(response.json()).resolves.toEqual({
      success: true,
      async: true,
      jobId: 'resume-execution:resume-execution-1',
      executionId: 'resume-execution-1',
      message: 'Resume execution queued',
      statusUrl: 'https://test.sim.ai/api/jobs/resume-execution:resume-execution-1',
    })
    expect(mockEnqueueResume).toHaveBeenCalledWith(
      'resume-execution',
      expect.objectContaining({ resumeExecutionId: 'resume-execution-1' }),
      expect.objectContaining({
        metadata: expect.objectContaining({ workflowId: WORKFLOW_ID }),
      })
    )
    expect(mockEnqueueResume.mock.calls[0]?.[2]).not.toHaveProperty('jobId')
  })

  it('uses deterministic dispatch for the v2 surface', async () => {
    mockGetPausedExecutionSnapshot.mockResolvedValueOnce(
      createPausedExecution({ executionMode: 'async' })
    )
    mockEnqueueOrStartResume.mockResolvedValueOnce({
      status: 'started',
      resumeExecutionId: 'resume-execution-1',
      resumeEntryId: 'resume-entry-1',
      pausedExecution: { id: 'paused-execution-1' },
      contextId: CONTEXT_ID,
      resumeInput: { approved: true },
      userId: WORKSPACE_BILLING_OWNER_ID,
    })

    const result = await resumeWorkflowRun.execute({
      principal: WORKSPACE_KEY_PRINCIPAL,
      input: {
        workflowId: WORKFLOW_ID,
        runId: EXECUTION_ID,
        contextId: CONTEXT_ID,
        resumeInput: { approved: true },
        surface: 'v2',
      },
    })

    expect(result).toMatchObject({ kind: 'async', executionId: 'resume-execution-1' })
    expect(mockEnqueueResume).toHaveBeenCalledWith(
      'resume-execution',
      expect.objectContaining({ resumeExecutionId: 'resume-execution-1' }),
      expect.objectContaining({
        jobId: 'resume-execution:resume-entry-1',
        metadata: expect.objectContaining({ workflowId: WORKFLOW_ID }),
      })
    )
  })

  it('queues inherited stream-mode resumes when the caller requires JSON', async () => {
    mockGetPausedExecutionSnapshot.mockResolvedValueOnce(
      createPausedExecution({ executionMode: 'stream' })
    )
    mockEnqueueOrStartResume.mockResolvedValueOnce({
      status: 'started',
      resumeExecutionId: 'resume-execution-1',
      resumeEntryId: 'resume-entry-1',
      pausedExecution: { id: 'paused-execution-1' },
      contextId: CONTEXT_ID,
      resumeInput: { approved: true },
      userId: WORKSPACE_BILLING_OWNER_ID,
    })

    const result = await resumeWorkflowRun.execute({
      principal: WORKSPACE_KEY_PRINCIPAL,
      input: {
        workflowId: WORKFLOW_ID,
        runId: EXECUTION_ID,
        contextId: CONTEXT_ID,
        resumeInput: { approved: true },
        surface: 'v2',
      },
    })

    expect(result).toMatchObject({ kind: 'async', executionId: 'resume-execution-1' })
    expect(mockEnqueueResume).toHaveBeenCalledWith(
      'resume-execution',
      expect.objectContaining({ resumeExecutionId: 'resume-execution-1' }),
      expect.objectContaining({ jobId: 'resume-execution:resume-entry-1' })
    )
  })

  describe('a synchronous resume whose run fails', () => {
    const STARTED_RESUME = {
      status: 'started',
      resumeExecutionId: 'resume-execution-1',
      resumeEntryId: 'resume-entry-1',
      pausedExecution: { id: 'paused-execution-1' },
      contextId: CONTEXT_ID,
      resumeInput: { approved: true },
      userId: 'current-api-key-user',
    }

    /** The shape the engine throws when a block fails mid-run: block context plus the partial result. */
    function inBandRunFailure() {
      const conditionBlock = {
        id: 'condition-1',
        metadata: { id: 'condition', name: 'Route' },
      } as SerializedBlock
      const error = buildBlockExecutionError({
        block: conditionBlock,
        error: new Error('Condition evaluation failed'),
      })
      attachExecutionResult(error, {
        success: false,
        output: { partial: true },
        error: error.message,
        logs: [],
        metadata: {
          startTime: '2026-08-05T00:00:00.000Z',
          endTime: '2026-08-05T00:00:01.000Z',
          duration: 1000,
        },
      })
      return error
    }

    function resumeOnV2Surface() {
      return executeResumeWorkflow({
        workflowId: WORKFLOW_ID,
        executionId: EXECUTION_ID,
        contextId: CONTEXT_ID,
        workspaceId: WORKSPACE_ID,
        userId: 'current-api-key-user',
        resumedBy: { subjectUserId: 'current-api-key-user' },
        resumeInput: { approved: true },
        isApiCaller: true,
        pollingSurface: 'v2',
        allowStreaming: false,
      })
    }

    beforeEach(() => {
      mockEnqueueOrStartResume.mockResolvedValueOnce(STARTED_RESUME)
    })

    it('settles an in-band failure as a failed run with a classified error', async () => {
      mockStartResumeExecution.mockRejectedValueOnce(inBandRunFailure())

      await expect(resumeOnV2Surface()).resolves.toEqual({
        kind: 'sync',
        executionId: 'resume-execution-1',
        success: false,
        status: 'failed',
        output: { partial: true },
        paused: null,
        error: 'Route: Condition evaluation failed',
        structuredError: {
          message: 'Condition evaluation failed',
          code: 'BLOCK_EXECUTION_FAILED',
          blockId: 'condition-1',
          blockName: 'Route',
          blockType: 'condition',
        },
        metadata: {
          startTime: '2026-08-05T00:00:00.000Z',
          endTime: '2026-08-05T00:00:01.000Z',
          duration: 1000,
        },
      })
    })

    it('still throws a failure that produced no run', async () => {
      const infrastructureFailure = new Error('Run buffer unavailable')
      mockStartResumeExecution.mockRejectedValueOnce(infrastructureFailure)

      await expect(resumeOnV2Surface()).rejects.toBe(infrastructureFailure)
    })

    it('keeps the legacy route answering an in-band failure with its 400 error body', async () => {
      mockStartResumeExecution.mockRejectedValueOnce(inBandRunFailure())
      const { request, context } = makeRequest()

      const response = await POST(request, context)

      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'Route: Condition evaluation failed' })
    })
  })

  it.each([
    { statusCode: 402, message: 'Member usage limit reached', retryable: false, body: undefined },
    { statusCode: 429, message: 'Target concurrency full', retryable: true, body: undefined },
    {
      statusCode: 503,
      message: 'Usage admission unavailable',
      retryable: true,
      body: 'Internal server error',
    },
  ])(
    'leaves the pause and queued input untouched when readmission returns $statusCode',
    async ({ statusCode, message, retryable, body }) => {
      mockPreprocessExecution.mockResolvedValueOnce({
        success: false,
        error: { statusCode, message, retryable },
      })
      const { request, context } = makeRequest()

      const response = await POST(request, context)

      expect(response.status).toBe(statusCode)
      expect(await response.json()).toEqual({ error: body ?? message })
      expect(mockEnqueueOrStartResume).not.toHaveBeenCalled()
    }
  )

  it('fails closed when the persisted snapshot has no billing attribution', async () => {
    mockGetPausedExecutionSnapshot.mockResolvedValueOnce(
      createPausedExecution({ billingAttribution: undefined })
    )
    const { request, context } = makeRequest()

    const response = await POST(request, context)

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'Internal server error',
    })
    expect(mockPreprocessExecution).not.toHaveBeenCalled()
    expect(mockEnqueueOrStartResume).not.toHaveBeenCalled()
  })

  it.each([
    [
      'workspace',
      createPausedExecution({
        billingAttribution: {
          ...structuredClone(PERSISTED_ATTRIBUTION),
          workspaceId: 'workspace-other',
        },
      }),
    ],
    [
      'actor',
      createPausedExecution({
        billingAttribution: {
          ...structuredClone(PERSISTED_ATTRIBUTION),
          actorUserId: 'actor-other',
        },
      }),
    ],
  ])('rejects a persisted %s attribution mismatch', async (_field, pausedExecution) => {
    mockGetPausedExecutionSnapshot.mockResolvedValueOnce(pausedExecution)
    const { request, context } = makeRequest()

    const response = await POST(request, context)

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'Internal server error',
    })
    expect(mockPreprocessExecution).not.toHaveBeenCalled()
    expect(mockEnqueueOrStartResume).not.toHaveBeenCalled()
  })

  it.each([
    ['workflow', createPausedExecution({ snapshotWorkflowId: 'workflow-other' })],
    ['execution', createPausedExecution({ snapshotExecutionId: 'execution-other' })],
  ])('rejects a persisted %s binding mismatch', async (_field, pausedExecution) => {
    mockGetPausedExecutionSnapshot.mockResolvedValueOnce(pausedExecution)
    const { request, context } = makeRequest()

    const response = await POST(request, context)

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'Internal server error',
    })
    expect(mockPreprocessExecution).not.toHaveBeenCalled()
    expect(mockEnqueueOrStartResume).not.toHaveBeenCalled()
  })
})
