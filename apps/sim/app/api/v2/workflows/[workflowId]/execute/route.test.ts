import {
  createMockRequest,
  dbChainMockFns,
  executionPreprocessingMock,
  executionPreprocessingMockFns,
  loggingSessionMock,
  loggingSessionMockFns,
  resetDbChainMock,
  setEnv,
  workflowAuthzMockFns,
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
  workflowsUtilsMock,
} from '@sim/testing'
import {
  createPersonalApiKeyPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import { admissionGateMock, admissionGateMockFns } from '@sim/testing/mocks/admission-gate.mock'
import { asyncJobsMock, asyncJobsMockFns } from '@sim/testing/mocks/async-jobs.mock'
import {
  billingUsageReservationMock,
  billingUsageReservationMockFns,
} from '@sim/testing/mocks/billing-usage-reservation.mock'
import { customBlockOperationsMock } from '@sim/testing/mocks/custom-block-operations.mock'
import { idMock, idMockFns } from '@sim/testing/mocks/id.mock'
import {
  permissionCheckMock,
  permissionCheckMockFns,
} from '@sim/testing/mocks/permission-check.mock'
import {
  MockV2ApiKeyUnauthenticatedError,
  v2ApiKeyAuthModuleMock,
  v2RateLimiterModuleMock,
  v2RouteMocks,
} from '@sim/testing/mocks/v2-route.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceApiKeyAuthorizationError } from '@/lib/core/application'
import { getRemainingExecutionMs } from '@/lib/core/execution-limits'
import { abortManualExecution } from '@/lib/execution/manual-cancellation'

const {
  mockClaimExecutionId,
  mockExecuteManualFromBlock,
  mockExecuteManualTrigger,
  mockExecuteWorkflowCore,
  mockHasDurableExecutionOwner,
  mockReleaseExecutionIdClaim,
} = vi.hoisted(() => ({
  mockClaimExecutionId: vi.fn(),
  mockExecuteManualFromBlock: vi.fn(),
  mockExecuteManualTrigger: vi.fn(),
  mockExecuteWorkflowCore: vi.fn(),
  mockHasDurableExecutionOwner: vi.fn(),
  mockReleaseExecutionIdClaim: vi.fn(),
}))

vi.mock('@/lib/core/admission/gate', () => admissionGateMock)

vi.mock('@/lib/workflows/application/execute-manual-workflow', () => ({
  executeManualWorkflowOperation: { execute: mockExecuteManualTrigger },
  executeManualWorkflowFromBlockOperation: { execute: mockExecuteManualFromBlock },
}))

vi.mock('@/lib/api/server/routes/v2-api-key-auth', () => v2ApiKeyAuthModuleMock)

vi.mock('@/lib/core/rate-limiter', () => v2RateLimiterModuleMock)

vi.mock('@/lib/billing/calculations/usage-reservation', () => billingUsageReservationMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/permission-groups/permission-check', () => permissionCheckMock)

vi.mock('@/lib/workflows/utils', () => workflowsUtilsMock)
vi.mock('@/lib/execution/preprocessing', () => executionPreprocessingMock)
vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)
vi.mock('@/lib/logs/execution/logging-session', () => loggingSessionMock)

vi.mock('@/lib/workflows/executor/execution-core', () => ({
  executeWorkflowCore: mockExecuteWorkflowCore,
}))

vi.mock('@/lib/workflows/executor/pause-persistence', () => ({
  handlePostExecutionPauseState: vi.fn(),
}))

vi.mock('@/lib/workflows/executor/execution-id-claim', () => ({
  claimExecutionId: mockClaimExecutionId,
  hasDurableExecutionOwner: mockHasDurableExecutionOwner,
  releaseExecutionIdClaim: mockReleaseExecutionIdClaim,
}))

vi.mock('@/lib/core/async-jobs', () => asyncJobsMock)

vi.mock('@/background/workflow-execution', () => ({
  executeWorkflowJob: vi.fn(),
}))

vi.mock('@/lib/workflows/custom-blocks/operations', () => customBlockOperationsMock)

vi.mock('@/blocks/custom/server-overlay', () => ({
  withCustomBlockOverlay: vi.fn(async (_rows: unknown, fn: () => unknown) => fn()),
}))

vi.mock('@/serializer', () => ({
  Serializer: class {
    serializeWorkflow() {
      return { blocks: [] }
    }
  },
}))

vi.mock('@/lib/execution/files', () => ({
  processInputFileFields: vi.fn(async (input: unknown) => input),
}))

vi.mock('@/lib/uploads/utils/user-file-base64.server', () => ({
  hydrateUserFilesWithBase64: vi.fn(async (output: unknown) => output),
}))

vi.mock('@/lib/execution/payloads/serializer', () => ({
  compactExecutionPayload: vi.fn(async (value: unknown) => value),
}))

vi.mock(import('@/lib/execution/payloads/large-value-ref'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, containsLargeValueRef: vi.fn().mockReturnValue(false) }
})

vi.mock('@sim/utils/id', () => idMock)

import { executeWorkflowService } from '@/lib/workflows/executor/execute-service'
import { attachExecutionResult } from '@/executor/utils/errors'
import { POST } from './route'

const mockEnqueue = asyncJobsMockFns.mockJobQueue.enqueue
mockEnqueue.mockResolvedValue('workflow-execution:execution-123')
const { mockRelease: mockAdmissionRelease } = admissionGateMockFns
const { mockReleaseExecutionSlot } = billingUsageReservationMockFns

const mockPreprocessExecution = executionPreprocessingMockFns.mockPreprocessExecution
const mockAuthorize = workflowAuthzMockFns.mockAuthorizeWorkflowByWorkspacePermission
const mockLoadDeployedWorkflowState = workflowsPersistenceUtilsMockFns.mockLoadDeployedWorkflowState
const mockAuthenticateV2ApiKey = v2RouteMocks.authenticate
const mockGenerateId = idMockFns.mockGenerateId
workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('read')
mockGenerateId.mockReturnValue('execution-123')
const mockCheckPreAuthRate = v2RouteMocks.preauthRate
const mockCheckOperationRate = v2RouteMocks.operationRate
const mockValidatePublicApiAllowed = permissionCheckMockFns.mockValidatePublicApiAllowed
const mockLoadWorkflowFromNormalizedTables =
  workflowsPersistenceUtilsMockFns.mockLoadWorkflowFromNormalizedTables

const billingAttribution = {
  actorUserId: 'actor-1',
  workspaceId: 'workspace-1',
  organizationId: null,
  billedAccountUserId: 'actor-1',
  billingEntity: { type: 'user' as const, id: 'actor-1' },
  billingPeriod: {
    start: '2026-07-01T00:00:00.000Z',
    end: '2026-08-01T00:00:00.000Z',
  },
  payerSubscription: null,
}

const workflowRecord = {
  id: 'workflow-1',
  userId: 'owner-1',
  workspaceId: 'workspace-1',
  isDeployed: true,
  variables: {},
}

const applicationContext = {
  workflowId: 'workflow-1',
  workflow: workflowRecord,
  workspaceId: 'workspace-1',
  workspaceOrganizationId: null,
  allowPersonalApiKeys: true,
  billedAccountUserId: 'actor-1',
}

function callExecute(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const req = createMockRequest('POST', body, {
    'Content-Type': 'application/json',
    'X-API-Key': 'test-key',
    ...headers,
  })
  return POST(req, createRouteContext({ workflowId: 'workflow-1' }))
}

function callPublicExecute(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const req = createMockRequest('POST', body, {
    'Content-Type': 'application/json',
    ...headers,
  })
  return POST(req, createRouteContext({ workflowId: 'workflow-1' }))
}

function callOAuthExecute(body: Record<string, unknown>) {
  const req = createMockRequest('POST', body, {
    'Content-Type': 'application/json',
    Authorization: 'Bearer sim_oat_token',
  })
  return POST(req, createRouteContext({ workflowId: 'workflow-1' }))
}

/**
 * Queues the two reads the anonymous public path makes, in order: the workflow's
 * public-API eligibility, then the workspace billing account it runs as. Keeping
 * them together stops a caller queueing only the first and getting an
 * indistinguishable 401 from the missing second.
 */
function queuePublicWorkflowReads(
  overrides: { isPublicApi?: boolean; isDeployed?: boolean; billedAccountUserId?: string } = {}
) {
  const { isPublicApi = true, isDeployed = true, billedAccountUserId = 'billing-1' } = overrides
  dbChainMockFns.limit.mockResolvedValueOnce([
    { isPublicApi, isDeployed, workspaceId: 'workspace-1' },
  ])
  dbChainMockFns.limit.mockResolvedValueOnce([{ billedAccountUserId }])
}

function authenticatePersonalKey() {
  mockAuthenticateV2ApiKey.mockResolvedValue({
    principal: createPersonalApiKeyPrincipal({ userId: 'actor-1' }),
    rateLimitSubjectIds: ['api-key:key-1', 'user:actor-1'],
    rateLimitSubscription: null,
    keyType: 'personal',
  })
}

describe('POST /api/v2/workflows/[workflowId]/execute', () => {
  beforeEach(() => {
    resetDbChainMock()
    setEnv({ NEXT_PUBLIC_APP_URL: 'http://localhost:3000' })
    mockGenerateId.mockReturnValue('execution-123')
    mockCheckPreAuthRate.mockResolvedValue({
      allowed: true,
      remaining: 599,
      resetAt: new Date('2026-08-08T05:00:00Z'),
    })
    mockCheckOperationRate.mockResolvedValue({
      allowed: true,
      remaining: 99,
      resetAt: new Date('2026-08-08T05:00:00Z'),
    })
    mockAuthenticateV2ApiKey.mockResolvedValue({
      principal: createWorkspaceApiKeyPrincipal(),
      rateLimitSubjectIds: ['api-key:key-1', 'workspace:workspace-1'],
      rateLimitSubscription: null,
      keyType: 'workspace',
    })
    dbChainMockFns.limit.mockResolvedValueOnce([
      {
        workflow: workflowRecord,
        workspace: {
          id: applicationContext.workspaceId,
          organizationId: applicationContext.workspaceOrganizationId,
          allowPersonalApiKeys: applicationContext.allowPersonalApiKeys,
          billedAccountUserId: applicationContext.billedAccountUserId,
        },
      },
    ])
    mockAuthorize.mockResolvedValue({ allowed: true, workflow: workflowRecord })
    mockClaimExecutionId.mockImplementation(async (executionId: string) => ({
      key: `workflow-execution-id:${executionId}`,
      token: `token-${executionId}`,
    }))
    mockHasDurableExecutionOwner.mockResolvedValue(false)
    mockPreprocessExecution.mockResolvedValue({
      success: true,
      actorUserId: 'actor-1',
      workflowRecord,
      actorSubscription: { plan: 'pro' },
      billingAttribution,
      executionTimeout: { sync: 60_000, async: 300_000 },
    })
    mockLoadDeployedWorkflowState.mockResolvedValue({
      blocks: {},
      edges: [],
      loops: {},
      parallels: {},
      variables: {},
    })
    mockExecuteWorkflowCore.mockResolvedValue({
      success: true,
      output: { result: 'done' },
      metadata: {
        duration: 42,
        startTime: '2026-07-31T00:00:00.000Z',
        endTime: '2026-07-31T00:00:01.000Z',
      },
    })
    const manualResult = {
      ok: true,
      executionId: 'execution-123',
      workflowId: 'workflow-1',
      status: 'completed',
      aborted: null,
      output: { result: 'manual done' },
      error: null,
      hasResponseBlock: false,
    }
    mockExecuteManualTrigger.mockResolvedValue(manualResult)
    mockExecuteManualFromBlock.mockResolvedValue(manualResult)
  })

  it('runs sync and returns the run resource in the v2 envelope', async () => {
    const res = await callExecute({ input: { hello: 'world' } })

    expect(res.status).toBe(200)
    expect(res.headers.get('X-Run-Id')).toBe('execution-123')
    const body = await res.json()
    expect(body.data).toMatchObject({
      runId: 'execution-123',
      workflowId: 'workflow-1',
      status: 'completed',
      output: { result: 'done' },
      blockOutputs: null,
      error: null,
      durationMs: 42,
    })
  })

  it('names where a paused run waits: the run to resume and each pause point', async () => {
    mockExecuteWorkflowCore.mockResolvedValueOnce({
      success: true,
      status: 'paused',
      output: {},
      pausePoints: [
        { contextId: 'ctx-1', pauseKind: 'human', resumeStatus: 'paused' },
        { contextId: 'ctx-2', pauseKind: 'time', resumeStatus: 'paused' },
      ],
      metadata: { duration: 5 },
    })

    const body = await (await callExecute({ input: {} })).json()

    expect(body.data).toMatchObject({
      status: 'paused',
      paused: {
        runId: 'execution-123',
        points: [
          { contextId: 'ctx-1', kind: 'human', status: 'paused' },
          { contextId: 'ctx-2', kind: 'time', status: 'paused' },
        ],
      },
    })
  })

  it('streams an immediate heartbeat and the same sync result when NDJSON is accepted', async () => {
    vi.useFakeTimers()
    try {
      let finishExecution!: (result: unknown) => void
      mockExecuteWorkflowCore.mockReturnValueOnce(
        new Promise((resolve) => {
          finishExecution = resolve
        })
      )

      const response = await callExecute(
        { input: { hello: 'world' } },
        { Accept: 'application/x-ndjson' }
      )

      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('application/x-ndjson')
      expect(response.headers.get('X-Run-Id')).toBe('execution-123')
      if (!response.body) throw new Error('Expected NDJSON response body')
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      expect(JSON.parse(decoder.decode((await reader.read()).value))).toMatchObject({
        type: 'heartbeat',
      })
      expect(mockAdmissionRelease).not.toHaveBeenCalled()
      expect(mockReleaseExecutionIdClaim).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(15_000)
      expect(JSON.parse(decoder.decode((await reader.read()).value))).toMatchObject({
        type: 'heartbeat',
      })

      finishExecution({
        success: true,
        output: { result: 'done' },
        metadata: {
          duration: 42,
          startTime: '2026-07-31T00:00:00.000Z',
          endTime: '2026-07-31T00:00:01.000Z',
        },
      })

      expect(JSON.parse(decoder.decode((await reader.read()).value))).toEqual({
        type: 'final',
        data: {
          runId: 'execution-123',
          workflowId: 'workflow-1',
          status: 'completed',
          output: { result: 'done' },
          blockOutputs: null,
          paused: null,
          error: null,
          startedAt: '2026-07-31T00:00:00.000Z',
          endedAt: '2026-07-31T00:00:01.000Z',
          durationMs: 42,
          executionTimeoutSeconds: 60,
        },
      })
      expect((await reader.read()).done).toBe(true)
      expect(mockAdmissionRelease).toHaveBeenCalledTimes(1)
      expect(mockReleaseExecutionIdClaim).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the JSON response when NDJSON is explicitly rejected', async () => {
    const response = await callExecute(
      { input: { hello: 'world' } },
      { Accept: 'application/json, application/x-ndjson;q=0' }
    )

    expect(response.headers.get('content-type')).toContain('application/json')
    expect(await response.json()).toMatchObject({
      data: { runId: 'execution-123', status: 'completed' },
    })
  })

  it('uses the heartbeat result transport for a manual draft run', async () => {
    authenticatePersonalKey()
    let finishExecution!: (result: unknown) => void
    const pending = new Promise((resolve) => {
      finishExecution = resolve
    })
    mockExecuteManualTrigger.mockResolvedValueOnce({
      ok: true,
      executionId: 'execution-123',
      pending,
      logged: Promise.resolve(),
      cancel: vi.fn(),
    })

    const response = await callExecute(
      { run: { source: 'draft' }, input: { hello: 'world' } },
      { Accept: 'application/x-ndjson' }
    )

    expect(response.headers.get('content-type')).toContain('application/x-ndjson')
    expect(mockExecuteManualTrigger).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ mode: 'sync-result-stream' }),
      })
    )
    if (!response.body) throw new Error('Expected NDJSON response body')
    const reader = response.body.getReader()
    await reader.read()

    finishExecution({
      ok: true,
      executionId: 'execution-123',
      workflowId: 'workflow-1',
      status: 'completed',
      aborted: null,
      output: { result: 'manual done' },
      error: null,
      hasResponseBlock: false,
    })

    const final = JSON.parse(new TextDecoder().decode((await reader.read()).value))
    expect(final).toMatchObject({
      type: 'final',
      data: { runId: 'execution-123', output: { result: 'manual done' } },
    })
    expect((await reader.read()).done).toBe(true)
    expect(mockAdmissionRelease).toHaveBeenCalledTimes(1)
  })

  it('returns status failed with a structured error instead of an HTTP error', async () => {
    const error = new Error('Send Email: Invalid credentials')
    Object.assign(error, { blockId: 'block-9', blockName: 'Send Email', blockType: 'gmail' })
    attachExecutionResult(error, {
      success: false,
      output: { partial: true },
      metadata: { duration: 10, startTime: 's', endTime: 'e' },
    })
    mockExecuteWorkflowCore.mockRejectedValue(error)

    const res = await callExecute({ input: {} })

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.status).toBe('failed')
    expect(body.data.runId).toBe('execution-123')
    expect(body.data.output).toEqual({ partial: true })
    expect(body.data.error).toEqual({
      message: 'Invalid credentials',
      code: 'BLOCK_EXECUTION_FAILED',
      blockId: 'block-9',
      blockName: 'Send Email',
      blockType: 'gmail',
    })
    // An agent reads the head of an oversized run, so the error precedes the unbounded output.
    const keys = Object.keys(body.data)
    expect(keys.indexOf('error')).toBeLessThan(keys.indexOf('output'))
    expect(keys.indexOf('durationMs')).toBeLessThan(keys.indexOf('output'))
  })

  it('queues async runs and returns a 202 receipt with the v2 runs statusUrl', async () => {
    const res = await callExecute({ input: {}, async: true })

    expect(res.status).toBe(202)
    const body = await res.json()
    expect(body.data).toEqual({
      runId: 'execution-123',
      statusUrl: 'http://localhost:3000/api/v2/workflows/workflow-1/runs/execution-123',
      executionTimeoutSeconds: 300,
    })
    expect(mockPreprocessExecution).toHaveBeenCalledWith(
      expect.objectContaining({ rateLimitCounter: 'async' })
    )
  })

  it('admits keyed execution through request-rate buckets before separate execution preprocessing', async () => {
    const response = await callExecute({ input: {} })

    expect(response.status).toBe(200)
    expect(mockCheckPreAuthRate).toHaveBeenCalledOnce()
    expect(mockCheckOperationRate).toHaveBeenCalledTimes(2)
    expect(mockCheckOperationRate).toHaveBeenCalledWith(
      'v2:workflows.execute:api-key:key-1',
      expect.anything(),
      1
    )
    expect(mockCheckOperationRate).toHaveBeenCalledWith(
      'v2:workflows.execute:workspace:workspace-1',
      expect.anything(),
      1
    )
    expect(mockPreprocessExecution).toHaveBeenCalledWith(
      expect.objectContaining({ rateLimitCounter: 'sync' })
    )
  })

  it('stops keyed execution at request-rate admission without consuming execution quota', async () => {
    mockCheckOperationRate
      .mockResolvedValueOnce({
        allowed: false,
        remaining: 0,
        resetAt: new Date('2026-08-08T05:00:00Z'),
        retryAfterMs: 12_000,
      })
      .mockResolvedValueOnce({
        allowed: true,
        remaining: 99,
        resetAt: new Date('2026-08-08T05:00:00Z'),
      })

    const response = await callExecute({ input: {} })

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('12')
    expect(mockPreprocessExecution).not.toHaveBeenCalled()
    expect(mockClaimExecutionId).not.toHaveBeenCalled()
  })

  it('dispatches a personal-key manual trigger run through the manual operation', async () => {
    authenticatePersonalKey()

    const res = await callExecute({
      input: { event: 'created' },
      run: { source: 'draft', entry: { type: 'trigger', blockId: 'slack-trigger' } },
    })

    expect(res.status).toBe(200)
    expect(mockExecuteManualTrigger).toHaveBeenCalledWith(
      expect.objectContaining({
        principal: expect.objectContaining({ kind: 'personal_api_key' }),
        input: expect.objectContaining({
          workflowId: 'workflow-1',
          input: { event: 'created' },
          mode: 'sync',
          triggerBlockId: 'slack-trigger',
          sample: false,
        }),
      })
    )
    expect(mockExecuteWorkflowCore).not.toHaveBeenCalled()
  })

  describe('names used before the draft-run rename', () => {
    it('keeps the draft-run limits for source manual: no async, no input beside the sample', async () => {
      authenticatePersonalKey()

      const asyncResponse = await callExecute({ run: { source: 'manual' }, async: true })
      expect(asyncResponse.status).toBe(400)
      expect((await asyncResponse.json()).error.message).toBe(
        'A draft run does not support async mode'
      )

      const withInput = await callExecute({
        input: { event: 'created' },
        run: { source: 'manual', entry: { type: 'trigger', useMockPayload: true } },
      })
      expect(withInput.status).toBe(400)
      expect((await withInput.json()).error.message).toBe(
        'input and run.entry.sample cannot be combined'
      )
      expect(mockExecuteManualTrigger).not.toHaveBeenCalled()
      expect(mockExecuteWorkflowCore).not.toHaveBeenCalled()
    })

    it('refuses useMockPayload and sample that disagree, before dispatch', async () => {
      authenticatePersonalKey()

      const response = await callExecute({
        run: { source: 'draft', entry: { type: 'trigger', sample: true, useMockPayload: false } },
      })

      expect(response.status).toBe(400)
      expect(JSON.stringify(await response.json())).toContain(
        'useMockPayload is the deprecated name of sample'
      )
      expect(mockExecuteManualTrigger).not.toHaveBeenCalled()
    })
  })

  it('dispatches an OAuth manual trigger run through the same manual operation', async () => {
    mockAuthenticateV2ApiKey.mockResolvedValue({
      principal: {
        kind: 'oauth_access_token',
        userId: 'actor-1',
        clientId: 'sim-cli',
        tokenId: 'token-1',
        scopes: ['api:write'],
        expiresAt: new Date('2099-01-01T00:00:00.000Z'),
      },
      rateLimitSubjectIds: ['oauth-token:token-1', 'user:actor-1'],
      rateLimitSubscription: null,
      keyType: 'oauth_access_token',
      keyExpiresAt: new Date('2099-01-01T00:00:00.000Z'),
    })

    const response = await callOAuthExecute({ run: { source: 'draft' } })

    expect(response.status).toBe(200)
    expect(mockExecuteManualTrigger).toHaveBeenCalledWith(
      expect.objectContaining({
        principal: expect.objectContaining({ kind: 'oauth_access_token', clientId: 'sim-cli' }),
      })
    )
  })

  it('returns the typed workspace-key denial for manual execution', async () => {
    mockExecuteManualTrigger.mockRejectedValueOnce(new WorkspaceApiKeyAuthorizationError())

    const response = await callExecute({ run: { source: 'draft' } })

    expect(response.status).toBe(403)
    expect((await response.json()).error.details.code).toBe('WORKSPACE_KEY_OPERATION_NOT_PERMITTED')
  })

  it('dispatches from-block with only the exact source run id from the wire', async () => {
    authenticatePersonalKey()

    const res = await callExecute({
      run: {
        source: 'draft',
        entry: { type: 'block', blockId: 'agent-1', sourceRunId: 'source-run-1' },
      },
    })

    expect(res.status).toBe(200)
    expect(mockExecuteManualFromBlock).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          blockId: 'agent-1',
          sourceRunId: 'source-run-1',
          mode: 'sync',
        }),
      })
    )
    expect(mockExecuteManualTrigger).not.toHaveBeenCalled()
  })

  it('passes a manual stream through without changing its response encoding', async () => {
    authenticatePersonalKey()
    mockExecuteManualTrigger.mockResolvedValueOnce({
      ok: true,
      executionId: 'execution-123',
      stream: new Response('data: "[DONE]"\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    })

    const response = await callExecute({ run: { source: 'draft' }, stream: true })

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toContain('text/event-stream')
    expect(response.headers.get('X-Run-Id')).toBe('execution-123')
    expect(await response.text()).toBe('data: "[DONE]"\n\n')
    expect(mockExecuteManualTrigger).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ mode: 'stream' }) })
    )
  })

  it('carries trusted manual and from-block controls through the shared execution service', async () => {
    const sourceSnapshot = {
      blockStates: {},
      executedBlocks: [],
      blockLogs: [],
      decisions: {},
      completedLoops: [],
      activeExecutionPath: [],
    }
    mockLoadWorkflowFromNormalizedTables.mockResolvedValueOnce({
      blocks: { 'agent-1': { id: 'agent-1', name: 'Agent' } },
      edges: [],
      loops: {},
      parallels: {},
      isFromNormalizedTables: true,
    })

    const result = await executeWorkflowService({
      workflowId: 'workflow-1',
      userId: 'actor-1',
      input: {},
      triggerType: 'manual',
      triggerBlockId: 'trigger-1',
      useDraftState: true,
      runFromBlock: {
        startBlockId: 'agent-1',
        sourceSnapshot,
        sourceExecutionId: 'source-run-1',
      },
      requestId: 'request-1',
      workflowRecord,
      useAuthenticatedUserAsActor: true,
      mode: 'sync',
      requestHeaders: new Headers(),
    })

    expect(result).toMatchObject({ ok: true, executionId: 'execution-123' })
    expect(mockPreprocessExecution).toHaveBeenCalledWith(
      expect.objectContaining({ triggerType: 'manual', checkDeployment: false })
    )
    expect(mockLoadWorkflowFromNormalizedTables).toHaveBeenCalledWith('workflow-1')
    expect(mockExecuteWorkflowCore).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshot: expect.objectContaining({
          metadata: expect.objectContaining({
            triggerType: 'manual',
            triggerBlockId: 'trigger-1',
            useDraftState: true,
          }),
        }),
        runFromBlock: {
          startBlockId: 'agent-1',
          sourceSnapshot,
          sourceExecutionId: 'source-run-1',
        },
      })
    )
  })

  it('maps malformed nested output selectors to an input failure', async () => {
    const result = await executeWorkflowService({
      workflowId: 'workflow-1',
      principal: createPersonalApiKeyPrincipal({ userId: 'actor-1' }),
      userId: 'actor-1',
      input: {},
      triggerType: 'api',
      requestId: 'request-1',
      workflowRecord,
      selectedOutputs: ['workflow//agent.content'],
      mode: 'stream',
      requestHeaders: new Headers(),
    })

    expect(result).toEqual({
      ok: false,
      failure: {
        kind: 'input',
        message: 'Invalid selectedOutputs: Invalid output selector: workflow//agent.content',
        statusCode: 400,
      },
    })
    expect(mockReleaseExecutionSlot).toHaveBeenCalledWith('execution-123')
  })

  it('rejects async manual execution and conflicting mock input before dispatch', async () => {
    authenticatePersonalKey()

    const asyncResponse = await callExecute({ run: { source: 'draft' }, async: true })
    expect(asyncResponse.status).toBe(400)
    expect((await asyncResponse.json()).error.message).toBe(
      'A draft run does not support async mode'
    )

    const conflictingInput = await callExecute({
      input: { event: 'created' },
      run: { source: 'draft', entry: { type: 'trigger', sample: true } },
    })
    expect(conflictingInput.status).toBe(400)
    expect((await conflictingInput.json()).error.message).toBe(
      'input and run.entry.sample cannot be combined'
    )
    expect(mockExecuteManualTrigger).not.toHaveBeenCalled()
  })

  it('rejects async combined with stream or output-shaping options', async () => {
    expect((await callExecute({ async: true, stream: true })).status).toBe(400)
    expect((await callExecute({ async: true, selectedOutputs: ['a.b'] })).status).toBe(400)
    expect((await callExecute({ async: true, includeFileBase64: true })).status).toBe(400)
    expect(mockPreprocessExecution).not.toHaveBeenCalled()
  })

  it('returns blockOutputs for selectedOutputs on a sync request', async () => {
    const agentBlockId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    mockLoadDeployedWorkflowState.mockResolvedValue({
      blocks: { [agentBlockId]: { id: agentBlockId, name: 'Agent 1' } },
      edges: [],
      loops: {},
      parallels: {},
      variables: {},
    })
    mockExecuteWorkflowCore.mockResolvedValue({
      success: true,
      output: { result: 'done' },
      logs: [
        {
          blockId: agentBlockId,
          blockName: 'Agent 1',
          startedAt: 's',
          endedAt: 'e',
          durationMs: 5,
          success: true,
          output: { content: 'hi', tokens: { total: 7 } },
        },
      ],
      metadata: {
        duration: 42,
        startTime: '2026-07-31T00:00:00.000Z',
        endTime: '2026-07-31T00:00:01.000Z',
      },
    })

    const res = await callExecute({
      input: {},
      selectedOutputs: ['Agent 1.content', 'Agent 1.absent', agentBlockId],
    })

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.blockOutputs).toEqual({
      'Agent 1.content': 'hi',
      [agentBlockId]: { content: 'hi', tokens: { total: 7 } },
    })
  })

  it('rejects a selectedOutputs selector whose block is unknown before running, naming the available blocks', async () => {
    const agentBlockId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const startBlockId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    mockLoadDeployedWorkflowState.mockResolvedValue({
      blocks: {
        [agentBlockId]: { id: agentBlockId, name: 'Agent 1' },
        [startBlockId]: { id: startBlockId, name: 'Start' },
      },
      edges: [],
      loops: {},
      parallels: {},
      variables: {},
    })

    const res = await callExecute({
      input: {},
      selectedOutputs: ['Agent 1.content', 'Agent 2.content'],
    })

    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error.message).toBe(
      'Invalid selectedOutputs: Unknown block "Agent 2" in selector "Agent 2.content". Available blocks: Agent 1, Start'
    )
    expect(mockExecuteWorkflowCore).not.toHaveBeenCalled()
  })

  it.each(['includeThinking', 'includeToolCalls'])(
    'rejects %s unless stream is true before checking the protocol header',
    async (option) => {
      const withProtocol = await callExecute(
        { [option]: true },
        { 'X-Sim-Stream-Protocol': 'agent-events-v1' }
      )
      const withoutProtocol = await callExecute({ [option]: true })

      expect(withProtocol.status).toBe(400)
      expect((await withProtocol.json()).error.message).toBe(
        'includeThinking and includeToolCalls require stream: true'
      )
      expect(withoutProtocol.status).toBe(400)
      expect((await withoutProtocol.json()).error.message).toBe(
        'includeThinking and includeToolCalls require stream: true'
      )
      expect(mockPreprocessExecution).not.toHaveBeenCalled()
    }
  )

  it('conceals a workspace-key/workflow mismatch as not found', async () => {
    mockAuthenticateV2ApiKey.mockResolvedValue({
      principal: createWorkspaceApiKeyPrincipal({ workspaceId: 'other-workspace' }),
      rateLimitSubjectIds: ['api-key:key-1', 'workspace:other-workspace'],
      rateLimitSubscription: null,
      keyType: 'workspace',
    })

    const res = await callExecute({ input: {} })

    expect(res.status).toBe(404)
    expect((await res.json()).error.code).toBe('NOT_FOUND')
  })

  it('rejects personal keys when the workspace disallows them', async () => {
    mockAuthenticateV2ApiKey.mockResolvedValue({
      principal: createPersonalApiKeyPrincipal({ userId: 'key-user-1' }),
      rateLimitSubjectIds: ['api-key:key-1', 'user:key-user-1'],
      rateLimitSubscription: null,
      keyType: 'personal',
    })
    dbChainMockFns.limit.mockReset()
    dbChainMockFns.limit.mockResolvedValueOnce([
      {
        workflow: workflowRecord,
        workspace: {
          id: applicationContext.workspaceId,
          organizationId: applicationContext.workspaceOrganizationId,
          allowPersonalApiKeys: false,
          billedAccountUserId: applicationContext.billedAccountUserId,
        },
      },
    ])

    const res = await callExecute({ input: {} })

    expect(res.status).toBe(403)
  })

  it('returns 409 CONFLICT for a reused X-Run-Id', async () => {
    mockClaimExecutionId.mockResolvedValue(null)

    const res = await callExecute(
      { input: {} },
      { 'X-Run-Id': '11111111-1111-4111-8111-111111111111' }
    )

    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error.code).toBe('CONFLICT')
    expect(body.error.message).toBe('Run ID has already been used')
    expect(body.error.details).toMatchObject({
      code: 'RUN_ID_CONFLICT',
      runId: '11111111-1111-4111-8111-111111111111',
    })
  })

  it('rejects an invalid X-Run-Id', async () => {
    const res = await callExecute({ input: {} }, { 'X-Run-Id': 'invalid run id' })

    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe('BAD_REQUEST')
    expect(mockPreprocessExecution).not.toHaveBeenCalled()
  })

  it('rejects an invalid API key without entering public execution', async () => {
    mockAuthenticateV2ApiKey.mockRejectedValueOnce(
      new MockV2ApiKeyUnauthenticatedError('Invalid API key')
    )

    const response = await callExecute({ input: {} }, { 'X-API-Key': 'invalid' })

    expect(response.status).toBe(401)
    expect((await response.json()).error.code).toBe('UNAUTHORIZED')
    expect(mockAuthorize).not.toHaveBeenCalled()
    expect(mockPreprocessExecution).not.toHaveBeenCalled()
  })

  it('surfaces the rate-limit failure with Retry-After', async () => {
    mockPreprocessExecution.mockResolvedValue({
      success: false,
      error: {
        message: 'Rate limit exceeded. Please try again later.',
        statusCode: 429,
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfterMs: 12_000,
      },
    })

    const res = await callExecute({ input: {} })

    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('12')
    expect((await res.json()).error.code).toBe('RATE_LIMITED')
  })

  it('tells a client how long to wait when a dependency is briefly unavailable', async () => {
    mockPreprocessExecution.mockResolvedValue({
      success: false,
      error: {
        message: 'Workflow execution identity is temporarily unavailable',
        statusCode: 503,
      },
    })

    const res = await callExecute({ input: {} })

    expect(res.status).toBe(503)
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0)
  })

  it('never advises a retry when an enqueue may already have started a run', async () => {
    mockPreprocessExecution.mockResolvedValue({
      success: false,
      error: {
        message: 'Async execution queue acceptance could not be confirmed',
        statusCode: 503,
        code: 'ASYNC_ENQUEUE_AMBIGUOUS',
      },
    })

    const res = await callExecute({ input: {} })

    expect(res.status).toBe(503)
    // Retrying without X-Run-Id would start, and bill, a second run of the same workflow.
    expect(res.headers.get('Retry-After')).toBeNull()
    expect((await res.json()).error.details.code).toBe('ASYNC_ENQUEUE_AMBIGUOUS')
  })

  it('runs the anonymous public path sync but refuses async', async () => {
    dbChainMockFns.limit.mockReset()
    queuePublicWorkflowReads()

    const okRes = await callPublicExecute({ input: {} })
    expect(okRes.status).toBe(200)
    expect(mockCheckPreAuthRate.mock.invocationCallOrder[0]).toBeLessThan(
      dbChainMockFns.select.mock.invocationCallOrder[0]
    )
    expect(mockAuthenticateV2ApiKey).not.toHaveBeenCalled()
    expect(mockCheckOperationRate).not.toHaveBeenCalled()
    expect(mockPreprocessExecution).toHaveBeenCalledWith(
      expect.objectContaining({ rateLimitCounter: 'sync' })
    )

    queuePublicWorkflowReads()
    const asyncRes = await callPublicExecute({ input: {}, async: true })
    expect(asyncRes.status).toBe(400)
  })

  it('refuses an anonymous caller an intermediate block output before running', async () => {
    const fetchId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const replyId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    mockLoadDeployedWorkflowState.mockResolvedValue({
      blocks: {
        [fetchId]: { id: fetchId, name: 'Fetch', type: 'api', enabled: true },
        [replyId]: { id: replyId, name: 'Reply', type: 'response', enabled: true },
      },
      edges: [{ id: 'edge-1', source: fetchId, target: replyId }],
      loops: {},
      parallels: {},
      variables: {},
    })
    dbChainMockFns.limit.mockReset()
    queuePublicWorkflowReads()

    const res = await callPublicExecute({
      input: {},
      selectedOutputs: ['fetch.data'],
    })

    expect(res.status).toBe(400)
    expect((await res.json()).error.message).not.toContain('Reply')
    expect(mockExecuteWorkflowCore).not.toHaveBeenCalled()
  })

  it('never permits manual execution on the anonymous public path', async () => {
    dbChainMockFns.limit.mockReset()
    queuePublicWorkflowReads()

    const response = await callPublicExecute({ run: { source: 'draft' } })

    expect(response.status).toBe(401)
    expect((await response.json()).error.message).toBe(
      'A draft run requires an OAuth access token or personal API key'
    )
    expect(mockExecuteManualTrigger).not.toHaveBeenCalled()
  })

  it('never permits a run named source manual on the anonymous public path', async () => {
    dbChainMockFns.limit.mockReset()
    queuePublicWorkflowReads()

    const response = await callPublicExecute({ run: { source: 'manual' } })

    expect(response.status).toBe(401)
    expect(mockExecuteManualTrigger).not.toHaveBeenCalled()
    expect(mockExecuteWorkflowCore).not.toHaveBeenCalled()
  })

  it('returns not found when a public workflow disappears before authorization', async () => {
    dbChainMockFns.limit.mockReset()
    queuePublicWorkflowReads()
    mockAuthorize.mockResolvedValueOnce({
      allowed: false,
      status: 404,
      message: 'Workflow not found',
      workflow: null,
      workspacePermission: null,
    })

    const response = await callPublicExecute({ input: {} })

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'Workflow not found' },
    })
    expect(mockPreprocessExecution).not.toHaveBeenCalled()
  })

  it('rejects anonymous abuse before looking up the workflow', async () => {
    mockCheckPreAuthRate.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetAt: new Date('2026-08-08T05:00:00Z'),
      retryAfterMs: 10_000,
    })

    const response = await callPublicExecute({ input: {} })

    expect(response.status).toBe(429)
    expect(dbChainMockFns.select).not.toHaveBeenCalled()
    expect(mockValidatePublicApiAllowed).not.toHaveBeenCalled()
    expect(mockAuthenticateV2ApiKey).not.toHaveBeenCalled()
  })

  it('401s non-public workflows without a key', async () => {
    dbChainMockFns.limit.mockReset()
    dbChainMockFns.limit.mockResolvedValueOnce([
      { isPublicApi: false, isDeployed: true, workspaceId: 'workspace-1' },
    ])

    const res = await callPublicExecute({ input: {} })

    expect(res.status).toBe(401)
    expect((await res.json()).error.code).toBe('UNAUTHORIZED')
    expect(mockAuthenticateV2ApiKey).not.toHaveBeenCalled()
    expect(mockCheckOperationRate).not.toHaveBeenCalled()
  })

  it('releases the unused execution-id claim after a failed preprocess', async () => {
    mockPreprocessExecution.mockResolvedValue({
      success: false,
      error: { message: 'Workflow not found', statusCode: 404 },
    })

    const res = await callExecute({ input: {} })

    expect(res.status).toBe(404)
    expect(mockReleaseExecutionIdClaim).toHaveBeenCalled()
  })

  it('rejects a call chain at the depth limit on the keyed and anonymous paths', async () => {
    const maxChain = Array.from({ length: 25 }, (_, i) => `wf-${i}`).join(',')

    const keyed = await callExecute({ input: {} }, { 'X-Sim-Via': maxChain })
    expect(keyed.status).toBe(409)
    const keyedBody = await keyed.json()
    expect(keyedBody.error.code).toBe('CONFLICT')
    expect(keyedBody.error.message).toContain('Maximum workflow call chain depth (25) exceeded')

    dbChainMockFns.limit.mockReset()
    queuePublicWorkflowReads()
    const anonymous = await callPublicExecute({ input: {} }, { 'X-Sim-Via': maxChain })
    expect(anonymous.status).toBe(409)
    expect((await anonymous.json()).error.code).toBe('CONFLICT')

    expect(mockPreprocessExecution).not.toHaveBeenCalled()
    expect(mockExecuteWorkflowCore).not.toHaveBeenCalled()
  })

  it('propagates an incoming call chain into the execution instead of resetting it', async () => {
    const keyed = await callExecute({ input: {} }, { 'X-Sim-Via': 'wf-a, wf-b' })
    expect(keyed.status).toBe(200)
    expect(mockExecuteWorkflowCore.mock.calls[0][0].snapshot.metadata.callChain).toEqual([
      'wf-a',
      'wf-b',
      'workflow-1',
    ])

    dbChainMockFns.limit.mockReset()
    queuePublicWorkflowReads()
    const anonymous = await callPublicExecute({ input: {} }, { 'X-Sim-Via': 'wf-a, wf-b' })
    expect(anonymous.status).toBe(200)
    expect(mockExecuteWorkflowCore.mock.calls[1][0].snapshot.metadata.callChain).toEqual([
      'wf-a',
      'wf-b',
      'workflow-1',
    ])
  })

  it('returns a safe error when canonical workflow lookup fails', async () => {
    dbChainMockFns.limit.mockReset()
    dbChainMockFns.limit.mockRejectedValueOnce(new Error('database connection details'))

    const response = await callExecute({ input: {} })

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    })
    expect(mockPreprocessExecution).not.toHaveBeenCalled()
  })
  describe('waitTimeoutSeconds', () => {
    const settledCore = {
      success: true,
      output: { result: 'done' },
      metadata: {
        duration: 42,
        startTime: '2026-07-31T00:00:00.000Z',
        endTime: '2026-07-31T00:00:01.000Z',
      },
    }
    /** A detached run is admitted under asynchronous limits, so it reports the async timeout. */
    const receipt = {
      runId: 'execution-123',
      statusUrl: 'http://localhost:3000/api/v2/workflows/workflow-1/runs/execution-123',
      executionTimeoutSeconds: 300,
    }

    /** A run the test settles by hand, recording the signal the executor was handed. */
    function holdRun() {
      const held: { signal?: AbortSignal; finish: (result: unknown) => void } = {
        finish: () => {},
      }
      mockExecuteWorkflowCore.mockImplementationOnce(
        ({ abortSignal }: { abortSignal: AbortSignal }) =>
          new Promise((resolve) => {
            held.signal = abortSignal
            held.finish = resolve
            abortSignal.addEventListener('abort', () =>
              resolve({ success: false, status: 'cancelled', output: {}, metadata: {} })
            )
          })
      )
      return held
    }

    function readLines(response: Response) {
      if (!response.body) throw new Error('Expected NDJSON response body')
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      return {
        reader,
        next: async () => {
          const chunk = await reader.read()
          return chunk.done ? null : JSON.parse(decoder.decode(chunk.value))
        },
      }
    }

    it('answers with the ordinary result when the run settles within the wait', async () => {
      const response = await callExecute(
        { input: {}, waitTimeoutSeconds: 30 },
        { Accept: 'application/x-ndjson' }
      )
      const lines = readLines(response)

      expect(await lines.next()).toMatchObject({ type: 'heartbeat' })
      expect(await lines.next()).toMatchObject({
        type: 'final',
        data: { runId: 'execution-123', status: 'completed', output: { result: 'done' } },
      })
      expect(await lines.next()).toBeNull()
    })

    it('admits a detachable run as an async run with the async timeout', async () => {
      const response = await callExecute({ input: {}, waitTimeoutSeconds: 30 })

      expect(response.status).toBe(200)
      expect((await response.json()).data).toMatchObject({
        runId: 'execution-123',
        status: 'completed',
      })
      expect(mockPreprocessExecution).toHaveBeenCalledWith(
        expect.objectContaining({ rateLimitCounter: 'async', executionType: 'async' })
      )
      const { abortSignal } = mockExecuteWorkflowCore.mock.calls[0][0]
      expect(getRemainingExecutionMs(abortSignal)).toBeGreaterThan(60_000)
    })

    it('detaches a run still going at the deadline and lets it finish in the background', async () => {
      vi.useFakeTimers()
      try {
        const held = holdRun()
        const response = await callExecute(
          { input: {}, waitTimeoutSeconds: 20 },
          { Accept: 'application/x-ndjson' }
        )
        const lines = readLines(response)
        expect(await lines.next()).toMatchObject({ type: 'heartbeat' })

        await vi.advanceTimersByTimeAsync(20_000)
        const frames = []
        for (let frame = await lines.next(); frame; frame = await lines.next()) frames.push(frame)
        expect(frames.filter((frame) => frame.type !== 'heartbeat')).toEqual([
          { type: 'detached', data: receipt },
        ])

        expect(held.signal?.aborted).toBe(false)
        expect(mockAdmissionRelease).not.toHaveBeenCalled()
        expect(mockReleaseExecutionIdClaim).not.toHaveBeenCalled()

        held.finish(settledCore)
        await vi.advanceTimersByTimeAsync(0)
        expect(mockAdmissionRelease).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('withholds the receipt until the run can be found by its id', async () => {
      vi.useFakeTimers()
      try {
        let logStarted!: () => void
        loggingSessionMockFns.mockWhenLogStarted.mockReturnValueOnce(
          new Promise<void>((resolve) => {
            logStarted = resolve
          })
        )
        const held = holdRun()
        const pending = Promise.resolve(callExecute({ input: {}, waitTimeoutSeconds: 1 }))
        await vi.advanceTimersByTimeAsync(5_000)
        let answered = false
        void pending.then(() => {
          answered = true
        })
        await vi.advanceTimersByTimeAsync(0)
        expect(answered).toBe(false)

        logStarted()
        const response = await pending
        expect(response.status).toBe(202)
        expect((await response.json()).data).toEqual(receipt)
        held.finish(settledCore)
      } finally {
        vi.useRealTimers()
      }
    })

    it('answers 202 with the run receipt on the JSON transport', async () => {
      vi.useFakeTimers()
      try {
        const held = holdRun()
        const pending = callExecute({ input: {}, waitTimeoutSeconds: 20 })
        await vi.advanceTimersByTimeAsync(20_000)
        const response = await pending

        expect(response.status).toBe(202)
        expect(response.headers.get('X-Run-Id')).toBe('execution-123')
        expect((await response.json()).data).toEqual(receipt)
        expect(held.signal?.aborted).toBe(false)
        expect(mockAdmissionRelease).not.toHaveBeenCalled()

        held.finish(settledCore)
        await vi.advanceTimersByTimeAsync(0)
        expect(mockAdmissionRelease).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps a detachable run going when the caller disconnects', async () => {
      const held = holdRun()
      const disconnect = new AbortController()
      const request = new NextRequest(new URL('http://localhost:3000/api/test'), {
        method: 'POST',
        headers: new Headers({
          'Content-Type': 'application/json',
          'X-API-Key': 'test-key',
          Accept: 'application/x-ndjson',
        }),
        body: JSON.stringify({ input: {}, waitTimeoutSeconds: 600 }),
        signal: disconnect.signal,
      })
      const response = await POST(request, createRouteContext({ workflowId: 'workflow-1' }))
      const lines = readLines(response)
      await lines.next()

      disconnect.abort()
      await lines.reader.cancel()

      expect(held.signal?.aborted).toBe(false)
      held.finish(settledCore)
    })

    it('stops a detached run through runs cancel in the process that holds it', async () => {
      const held = holdRun()
      const response = await callExecute(
        { input: {}, waitTimeoutSeconds: 600 },
        { Accept: 'application/x-ndjson' }
      )
      const lines = readLines(response)
      await lines.next()

      expect(abortManualExecution('execution-123')).toBe(true)
      expect(await lines.next()).toMatchObject({
        type: 'final',
        data: { runId: 'execution-123', status: 'cancelled' },
      })
      expect(held.signal?.aborted).toBe(true)
      expect(abortManualExecution('execution-123')).toBe(false)
    })

    it('refuses a wait on runs that never hold the response', async () => {
      expect((await callExecute({ waitTimeoutSeconds: 30, async: true })).status).toBe(400)
      expect((await callExecute({ waitTimeoutSeconds: 30, stream: true })).status).toBe(400)

      dbChainMockFns.limit.mockReset()
      queuePublicWorkflowReads()
      expect((await callPublicExecute({ waitTimeoutSeconds: 30 })).status).toBe(400)
      expect(mockPreprocessExecution).not.toHaveBeenCalled()
    })

    it('accepts an execution timeout only on a run that may outlive the response', async () => {
      expect((await callExecute({ executionTimeoutSeconds: 60 })).status).toBe(400)

      const response = await callExecute({ executionTimeoutSeconds: 60, waitTimeoutSeconds: 30 })
      expect(response.status).toBe(200)
      expect(mockPreprocessExecution).toHaveBeenCalledWith(
        expect.objectContaining({ requestedTimeoutSeconds: 60 })
      )
    })

    it('dispatches a detachable manual draft run without tying it to the request', async () => {
      authenticatePersonalKey()

      const response = await callExecute({
        run: { source: 'draft', stopAfterBlockId: 'agent-1' },
        waitTimeoutSeconds: 30,
      })

      expect(response.status).toBe(200)
      const call = mockExecuteManualTrigger.mock.calls[0][0]
      expect(call.input).toMatchObject({
        mode: 'sync-result-stream',
        detachable: true,
        stopAfterBlockId: 'agent-1',
      })
      expect(call.input.abortSignal).toBeUndefined()
    })
  })
})
