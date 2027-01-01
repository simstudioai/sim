import type { webhook, workflow } from '@sim/db/schema'
import {
  createMockRequest,
  executionPreprocessingMock,
  executionPreprocessingMockFns,
  queueTableRows,
  resetDbChainMock,
  schemaMock,
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
} from '@sim/testing'
import { admissionGateMock } from '@sim/testing/mocks/admission-gate.mock'
import { asyncJobsMock, asyncJobsMockFns } from '@sim/testing/mocks/async-jobs.mock'
import {
  billingSubscriptionUtilsMock,
  billingSubscriptionUtilsMockFns,
} from '@sim/testing/mocks/billing-subscription-utils.mock'
import {
  billingUsageReservationMock,
  billingUsageReservationMockFns,
} from '@sim/testing/mocks/billing-usage-reservation.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { idMock, idMockFns } from '@sim/testing/mocks/id.mock'
import { redisConfigMockFns, resetRedisConfigMock } from '@sim/testing/mocks/redis-config.mock'
import { createMockRedis } from '@sim/testing/mocks/redis.mock'
import { NextRequest, NextResponse } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ADMISSION_REJECTION_CODE } from '@/lib/core/admission/rejection'
import {
  ADMISSION_ERROR_CODE,
  ADMISSION_RETRY_AFTER_SECONDS,
} from '@/lib/core/admission/transient-failure'

type WebhookRecord = typeof webhook.$inferSelect
type WorkflowRecord = typeof workflow.$inferSelect
type WebhookLookupRow = {
  webhook: Pick<WebhookRecord, 'id' | 'workflowId' | 'path' | 'createdAt'>
  workflow: Pick<WorkflowRecord, 'id'>
}

const { mockEnqueue, mockExecuteWebhookJob, mockProviderHandler, mockResolveBackgroundWebhookEnv } =
  vi.hoisted(() => ({
    mockEnqueue: vi.fn(),
    mockResolveBackgroundWebhookEnv: vi.fn(),
    mockExecuteWebhookJob: vi.fn().mockResolvedValue({ success: true }),
    mockProviderHandler: { current: {} as Record<string, unknown> },
  }))

const mockPreprocessExecution = executionPreprocessingMockFns.mockPreprocessExecution

billingSubscriptionUtilsMockFns.mockCheckEnterprisePlan.mockReturnValue(true)
billingSubscriptionUtilsMockFns.mockCheckTeamPlan.mockReturnValue(true)

vi.mock('@sim/utils/id', () => idMock)

vi.mock('@/lib/billing/subscriptions/utils', () => billingSubscriptionUtilsMock)

vi.mock('@/lib/billing/calculations/usage-reservation', () => billingUsageReservationMock)

vi.mock('@/lib/core/async-jobs', () => asyncJobsMock)

vi.mock('@/lib/core/admission/gate', () => admissionGateMock)

vi.mock('@sim/security/compare', () => ({
  safeCompare: vi.fn().mockReturnValue(true),
}))

vi.mock('@/lib/execution/preprocessing', () => executionPreprocessingMock)
vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)

vi.mock('@/lib/webhooks/pending-verification', () => ({
  getPendingWebhookVerification: vi.fn(),
  matchesPendingWebhookVerificationProbe: vi.fn().mockReturnValue(false),
  requiresPendingWebhookVerification: vi.fn().mockReturnValue(false),
}))

vi.mock('@/lib/webhooks/utils', () => ({
  convertSquareBracketsToTwiML: vi.fn((value: string) => value),
}))

vi.mock('@/lib/webhooks/utils.server', () => ({
  handleSlackChallenge: vi.fn().mockReturnValue(null),
  handleWhatsAppVerification: vi.fn().mockResolvedValue(null),
}))

vi.mock('@/lib/webhooks/providers', () => ({
  getProviderHandler: vi.fn(() => mockProviderHandler.current),
}))

vi.mock('@/lib/webhooks/env-resolver', () => ({
  resolveBackgroundWebhookEnv: mockResolveBackgroundWebhookEnv,
}))

vi.mock('@/background/webhook-execution', () => ({
  executeWebhookJob: mockExecuteWebhookJob,
}))

vi.mock('@/executor/utils/reference-validation', () => ({
  resolveEnvVarReferences: vi.fn((value: string) => value),
}))

vi.mock('@/triggers/confluence/utils', () => ({
  isConfluencePayloadMatch: vi.fn().mockReturnValue(true),
}))

vi.mock('@/triggers/constants', () => ({
  isPollingWebhookProvider: vi.fn((provider: string) => provider === 'gmail'),
}))

vi.mock('@/triggers/github/utils', () => ({
  isGitHubEventMatch: vi.fn().mockReturnValue(true),
}))

vi.mock('@/triggers/jira/utils', () => ({
  isJiraEventMatch: vi.fn().mockReturnValue(true),
}))

import { findRecentlyRefusedWorkspaces } from '@/lib/webhooks/polling/admission-refusals'
import {
  checkWebhookPreprocessing,
  dispatchResolvedWebhookTarget,
  findAllWebhooksForPath,
  handleProviderChallenges,
  parseWebhookBody,
  processPolledWebhookEvent,
  verifyProviderAuth,
} from '@/lib/webhooks/processor'
import { resolveEnvVarReferences } from '@/executor/utils/reference-validation'

const mockGetInlineJobQueue = asyncJobsMockFns.mockGetInlineJobQueue
const mockGetJobQueue = asyncJobsMockFns.mockGetJobQueue
const mockShouldExecuteInline = asyncJobsMockFns.mockShouldExecuteInline

const mockReleaseExecutionSlot = billingUsageReservationMockFns.mockReleaseExecutionSlot

const mockGenerateId = idMockFns.mockGenerateId
idMockFns.mockGenerateShortId.mockImplementation(() => 'mock-short-id')

afterAll(resetDbChainMock)

function makeWebhookRecord(overrides: Partial<WebhookRecord>): WebhookRecord {
  const now = new Date('2026-01-01T00:00:00.000Z')
  return {
    id: 'webhook-1',
    workflowId: 'workflow-1',
    deploymentVersionId: null,
    blockId: null,
    path: 'incoming/test',
    provider: 'generic',
    providerConfig: {},
    isActive: true,
    failedCount: 0,
    lastFailedAt: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

function makeWorkflowRecord(overrides: Partial<WorkflowRecord>): WorkflowRecord {
  const now = new Date('2026-01-01T00:00:00.000Z')
  return {
    id: 'workflow-1',
    userId: 'owner-1',
    workspaceId: 'workspace-1',
    folderId: null,
    sortOrder: 0,
    name: 'Webhook workflow',
    description: null,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
    isDeployed: true,
    deployedAt: now,
    isPublicApi: false,
    locked: false,
    runCount: 0,
    lastRunAt: null,
    variables: {},
    archivedAt: null,
    ...overrides,
  }
}

const billingAttribution = {
  actorUserId: 'actor-user-1',
  workspaceId: 'workspace-1',
  organizationId: null,
  billedAccountUserId: 'actor-user-1',
  billingEntity: { type: 'user' as const, id: 'actor-user-1' },
  billingPeriod: {
    start: '2026-07-01T00:00:00.000Z',
    end: '2026-08-01T00:00:00.000Z',
  },
  payerSubscription: null,
}

describe('findAllWebhooksForPath cross-tenant collision', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  const makeRow = (workflowId: string, webhookId: string, createdAt: Date) => ({
    webhook: { id: webhookId, workflowId, path: 'shared-path', createdAt },
    workflow: { id: workflowId },
  })

  const queueLookup = (rows: WebhookLookupRow[], claim: Array<{ workflowId: string }> = []) => {
    queueTableRows(schemaMock.webhook, rows)
    queueTableRows(schemaMock.webhookPathClaim, claim)
  }

  it('drops foreign rows when a path collides across workflows, keeping the earliest owner', async () => {
    const victim = makeRow('victim-workflow', 'victim-wh', new Date('2026-01-01'))
    const attacker = makeRow('attacker-workflow', 'attacker-wh', new Date('2026-05-01'))
    queueLookup([attacker, victim])

    const results = await findAllWebhooksForPath({ requestId: 'req-2', path: 'shared-path' })

    expect(results).toHaveLength(1)
    expect(results[0].webhook.id).toBe('victim-wh')
    expect(results[0].webhook.workflowId).toBe('victim-workflow')
  })

  it('prefers the path-claim owner over an earlier-created interloper', async () => {
    const interloper = makeRow('interloper-workflow', 'interloper-wh', new Date('2026-01-01'))
    const claimHolder = makeRow('claim-workflow', 'claim-wh', new Date('2026-05-01'))
    queueLookup([interloper, claimHolder], [{ workflowId: 'claim-workflow' }])

    const results = await findAllWebhooksForPath({ requestId: 'req-6', path: 'shared-path' })

    expect(results).toHaveLength(1)
    expect(results[0].webhook.workflowId).toBe('claim-workflow')
  })

  it('falls back to earliest registration when the claim owner has no deliverable rows', async () => {
    const victim = makeRow('victim-workflow', 'victim-wh', new Date('2026-01-01'))
    const attacker = makeRow('attacker-workflow', 'attacker-wh', new Date('2026-05-01'))
    queueLookup([attacker, victim], [{ workflowId: 'absent-workflow' }])

    const results = await findAllWebhooksForPath({ requestId: 'req-7', path: 'shared-path' })

    expect(results).toHaveLength(1)
    expect(results[0].webhook.workflowId).toBe('victim-workflow')
  })

  it("preserves the owner's full multi-webhook match while dropping a foreign row", async () => {
    const victimA = makeRow('victim-workflow', 'victim-wh-a', new Date('2026-01-01'))
    const victimB = makeRow('victim-workflow', 'victim-wh-b', new Date('2026-01-03'))
    const attacker = makeRow('attacker-workflow', 'attacker-wh', new Date('2026-05-01'))
    queueLookup([victimB, attacker, victimA])

    const results = await findAllWebhooksForPath({ requestId: 'req-5', path: 'shared-path' })

    expect(results).toHaveLength(2)
    expect(results.every((r) => r.webhook.workflowId === 'victim-workflow')).toBe(true)
    expect(results.map((r) => r.webhook.id).sort()).toEqual(['victim-wh-a', 'victim-wh-b'])
  })
})

describe('webhook admission failures', () => {
  beforeEach(() => {
    mockGenerateId.mockReturnValue('generated-execution-id')
  })

  it.each([
    {
      statusCode: 429,
      code: ADMISSION_ERROR_CODE.RESERVATION_CONCURRENCY,
      cause: undefined,
    },
    {
      statusCode: 503,
      code: ADMISSION_ERROR_CODE.RESERVATION_INFRASTRUCTURE,
      cause: { code: ADMISSION_ERROR_CODE.RESERVATION_INFRASTRUCTURE },
    },
  ])(
    'returns stable retry semantics for transient generic admission $statusCode',
    async ({ statusCode, code, cause }) => {
      mockPreprocessExecution.mockResolvedValueOnce({
        success: false,
        error: {
          message: 'Admission temporarily unavailable',
          statusCode,
          code,
          retryable: true,
          ...(cause ? { cause } : {}),
        },
      })

      const result = await checkWebhookPreprocessing(
        makeWorkflowRecord({}),
        makeWebhookRecord({ path: 'incoming', provider: 'generic' }),
        'request-1'
      )

      expect(result.transientAdmissionFailure).toMatchObject({ statusCode, code })
      expect(result.error?.status).toBe(statusCode)
      expect(result.error?.headers.get('Retry-After')).toBe(String(ADMISSION_RETRY_AFTER_SECONDS))
      await expect(result.error?.json()).resolves.toMatchObject({
        error: 'Admission temporarily unavailable',
        code,
        retryable: true,
        retryAfterSeconds: ADMISSION_RETRY_AFTER_SECONDS,
      })
    }
  )

  it.each([
    { statusCode: 402, retryable: true },
    { statusCode: 403, retryable: true },
    { statusCode: 429, retryable: true, code: 'RATE_LIMIT_EXCEEDED' },
  ])(
    'does not add retry semantics to a $statusCode failure',
    async ({ statusCode, retryable, code }) => {
      mockPreprocessExecution.mockResolvedValueOnce({
        success: false,
        error: {
          message: 'Admission denied',
          statusCode,
          retryable,
          ...(code ? { code } : {}),
        },
      })

      const result = await checkWebhookPreprocessing(
        makeWorkflowRecord({}),
        makeWebhookRecord({ path: 'incoming', provider: 'generic' }),
        'request-1'
      )

      expect(result.transientAdmissionFailure).toBeUndefined()
      expect(result.error?.status).toBe(statusCode)
      expect(result.error?.headers.get('Retry-After')).toBeNull()
      await expect(result.error?.json()).resolves.toEqual({ error: 'Admission denied' })
    }
  )
})

describe('deterministic admission rejections', () => {
  const usageLimitRefusal = {
    success: false,
    error: {
      message: 'Usage limit exceeded',
      statusCode: 402,
      code: ADMISSION_REJECTION_CODE.USAGE_LIMIT_EXCEEDED,
    },
  }

  const dispatch = (provider: string) =>
    dispatchResolvedWebhookTarget(
      makeWebhookRecord({ path: 'incoming/bot', provider }),
      makeWorkflowRecord({}),
      { update_id: 1 },
      createMockRequest('POST', { update_id: 1 }) as NextRequest,
      { requestId: 'request-1', path: 'incoming/bot' }
    )

  beforeEach(() => {
    mockGenerateId.mockReturnValue('generated-execution-id')
    mockProviderHandler.current = {}
  })

  it.each([
    { name: 'usage limit', error: usageLimitRefusal.error },
    {
      name: 'suspended account',
      error: {
        message: 'Account suspended',
        statusCode: 403,
        code: ADMISSION_REJECTION_CODE.ACCOUNT_SUSPENDED,
      },
    },
  ])(
    'acknowledges a $name refusal with an empty 200 for a provider that opts in',
    async ({ error }) => {
      mockProviderHandler.current = { acknowledgeAdmissionRejections: true }
      mockPreprocessExecution.mockResolvedValueOnce({ success: false, error })

      const result = await dispatch('telegram')

      expect(result.outcome).toBe('ignored')
      expect(result.response.status).toBe(200)
      expect(await result.response.text()).toBe('')
    }
  )

  it('keeps the 402 for a provider that does not opt in', async () => {
    mockPreprocessExecution.mockResolvedValueOnce(usageLimitRefusal)

    const result = await dispatch('generic')

    expect(result.outcome).toBe('failed')
    expect(result.response.status).toBe(402)
  })

  it.each([
    {
      name: 'rate limit',
      error: {
        message: 'Rate limit exceeded',
        statusCode: 429,
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfterMs: 1000,
      },
    },
    {
      name: 'reservation outage',
      error: {
        message: 'Usage admission unavailable',
        statusCode: 503,
        code: ADMISSION_ERROR_CODE.RESERVATION_INFRASTRUCTURE,
        retryable: true,
      },
    },
    {
      name: 'payer headroom',
      error: {
        message: 'No headroom',
        statusCode: 402,
        code: ADMISSION_ERROR_CODE.RESERVATION_PAYER_HEADROOM,
        retryable: false,
      },
    },
    {
      name: 'member headroom',
      error: {
        message: 'No headroom',
        statusCode: 402,
        code: ADMISSION_ERROR_CODE.RESERVATION_MEMBER_HEADROOM,
        retryable: false,
      },
    },
    {
      name: 'unreadable usage ledger',
      error: { message: 'Usage unavailable', statusCode: 402 },
    },
    { name: 'uncoded failure', error: { message: 'Internal error', statusCode: 500 } },
  ])('still fails a $name for an opted-in provider so the sender retries', async ({ error }) => {
    mockProviderHandler.current = { acknowledgeAdmissionRejections: true }
    mockPreprocessExecution.mockResolvedValueOnce({ success: false, error })

    const result = await dispatch('telegram')

    expect(result.outcome).toBe('failed')
    expect(result.response.status).toBe(error.statusCode)
  })

  it('records a polled refusal so the next poll tick skips the workspace', async () => {
    const store = new Map<string, string>()
    const redis = createMockRedis()
    redis.set.mockImplementation(async (key: string, value: string) => {
      store.set(key, value)
      return 'OK'
    })
    Object.assign(redis, {
      mget: vi.fn(async (...keys: string[]) => keys.map((key) => store.get(key) ?? null)),
    })
    redisConfigMockFns.mockGetRedisClient.mockReturnValue(redis)
    setEnvFlags({ isBillingEnabled: true })
    mockPreprocessExecution.mockResolvedValueOnce(usageLimitRefusal)

    try {
      await processPolledWebhookEvent(
        makeWebhookRecord({ provider: 'rss' }),
        makeWorkflowRecord({ workspaceId: 'workspace-refused' }),
        { item: {} },
        'request-1'
      )

      expect(await findRecentlyRefusedWorkspaces(['workspace-refused', 'workspace-1'])).toEqual(
        new Set(['workspace-refused'])
      )
    } finally {
      resetEnvFlagsMock()
      resetRedisConfigMock()
    }
  })

  it('hands a poller the raw refusal and its code even when the provider acknowledges', async () => {
    mockProviderHandler.current = { acknowledgeAdmissionRejections: true }
    mockPreprocessExecution.mockResolvedValueOnce(usageLimitRefusal)

    const result = await processPolledWebhookEvent(
      makeWebhookRecord({ provider: 'rss' }),
      makeWorkflowRecord({}),
      { item: {} },
      'request-1'
    )

    expect(result).toMatchObject({
      success: false,
      statusCode: 402,
      code: ADMISSION_REJECTION_CODE.USAGE_LIMIT_EXCEEDED,
    })
  })

  it.each([
    {
      refusal: 'headroom held by runs in flight',
      error: {
        message: 'This billing account has no guaranteed base-charge headroom.',
        statusCode: 402,
        code: ADMISSION_ERROR_CODE.RESERVATION_PAYER_HEADROOM,
        retryable: false,
      },
    },
    {
      refusal: 'an unreadable usage ledger',
      error: { message: 'Usage limit check unavailable', statusCode: 402, retryable: true },
    },
  ])('hands a poller the code and retry verdict of $refusal', async ({ error }) => {
    mockPreprocessExecution.mockResolvedValueOnce({ success: false, error })

    const result = await processPolledWebhookEvent(
      makeWebhookRecord({ provider: 'gmail' }),
      makeWorkflowRecord({}),
      { email: {} },
      'request-1'
    )

    expect(result).toMatchObject({
      success: false,
      statusCode: error.statusCode,
      retryable: error.retryable,
      ...('code' in error ? { code: error.code } : {}),
    })
  })
})

describe('webhook processor execution identity', () => {
  beforeEach(() => {
    mockPreprocessExecution.mockResolvedValue({
      success: true,
      actorUserId: 'actor-user-1',
      billingAttribution,
      executionTimeout: { sync: 0, async: 120_000 },
    })
    mockEnqueue.mockResolvedValue('job-1')
    mockGetInlineJobQueue.mockResolvedValue({ enqueue: mockEnqueue })
    mockGetJobQueue.mockResolvedValue({ enqueue: mockEnqueue })
    mockProviderHandler.current = {}
    mockShouldExecuteInline.mockReturnValue(false)
    mockGenerateId.mockReturnValue('generated-execution-id')
    workflowsPersistenceUtilsMockFns.mockBlockExistsInDeployment.mockResolvedValue(true)
  })

  it('reuses preprocessing execution identity when queueing a polling webhook', async () => {
    const expectedCorrelation = {
      executionId: 'generated-execution-id',
      requestId: 'request-1',
      source: 'webhook',
      workflowId: 'workflow-1',
      webhookId: 'webhook-1',
      path: 'incoming/gmail',
      provider: 'gmail',
      triggerType: 'webhook',
    }

    const result = await dispatchResolvedWebhookTarget(
      makeWebhookRecord({
        path: 'incoming/gmail',
        provider: 'gmail',
        deploymentVersionId: 'deployment-admitted',
      }),
      makeWorkflowRecord({}),
      { event: 'message.received' },
      createMockRequest('POST', { event: 'message.received' }) as NextRequest,
      {
        requestId: 'request-1',
        path: 'incoming/gmail',
      }
    )

    expect(result.outcome).toBe('queued')
    expect(mockGenerateId).toHaveBeenCalledTimes(1)
    expect(mockEnqueue).toHaveBeenCalledWith(
      'webhook-execution',
      expect.objectContaining({
        workflowId: 'workflow-1',
        provider: 'gmail',
        deploymentVersionId: 'deployment-admitted',
      }),
      expect.objectContaining({
        metadata: expect.objectContaining({
          workflowId: 'workflow-1',
          workspaceId: 'workspace-1',
          userId: 'actor-user-1',
          correlation: expectedCorrelation,
        }),
      })
    )
    expect(mockReleaseExecutionSlot).not.toHaveBeenCalled()
  })

  it('carries request query parameters into the queued payload', async () => {
    await dispatchResolvedWebhookTarget(
      makeWebhookRecord({ path: 'incoming/hook', provider: 'generic' }),
      makeWorkflowRecord({}),
      {},
      createMockRequest(
        'GET',
        undefined,
        {},
        'http://localhost:3000/api/webhooks/trigger/incoming/hook?srcId=123&title=Hello%20World'
      ) as NextRequest,
      { requestId: 'request-1', path: 'incoming/hook' }
    )

    expect(mockEnqueue).toHaveBeenCalledWith(
      'webhook-execution',
      expect.objectContaining({ query: { srcId: '123', title: 'Hello World' } }),
      expect.anything()
    )
  })

  it('releases the reservation when enqueue fails before ownership transfer', async () => {
    mockEnqueue.mockRejectedValueOnce(new Error('queue unavailable'))

    const result = await dispatchResolvedWebhookTarget(
      makeWebhookRecord({
        path: 'incoming/gmail',
        provider: 'gmail',
        blockId: 'block-1',
      }),
      makeWorkflowRecord({}),
      { event: 'message.received' },
      createMockRequest('POST', { event: 'message.received' }),
      {
        requestId: 'request-1',
        path: 'incoming/gmail',
      }
    )

    expect(result.response.status).toBe(500)
    expect(mockReleaseExecutionSlot).toHaveBeenCalledOnce()
    expect(mockReleaseExecutionSlot).toHaveBeenCalledWith('generated-execution-id')
  })
})

describe('polled webhook reservation ownership', () => {
  const foundWebhook = {
    id: 'webhook-1',
    workflowId: 'workflow-1',
    path: 'incoming/gmail',
    provider: 'gmail',
    providerConfig: {},
    blockId: 'block-1',
  }
  const foundWorkflow = {
    id: 'workflow-1',
    userId: 'owner-1',
    workspaceId: 'workspace-1',
  }

  beforeEach(() => {
    mockGenerateId.mockReturnValue('generated-execution-id')
    mockPreprocessExecution.mockResolvedValue({
      success: true,
      actorUserId: 'actor-user-1',
      billingAttribution,
      executionTimeout: { sync: 0, async: 120_000 },
    })
    mockEnqueue.mockResolvedValue('job-1')
    mockGetInlineJobQueue.mockResolvedValue({ enqueue: mockEnqueue })
    mockGetJobQueue.mockResolvedValue({ enqueue: mockEnqueue })
    mockShouldExecuteInline.mockReturnValue(false)
    workflowsPersistenceUtilsMockFns.mockBlockExistsInDeployment.mockResolvedValue(true)
  })

  it('releases the reservation when polled webhook enqueue fails', async () => {
    mockEnqueue.mockRejectedValueOnce(new Error('queue unavailable'))

    const result = await processPolledWebhookEvent(
      makeWebhookRecord(foundWebhook),
      makeWorkflowRecord(foundWorkflow),
      { event: 'message.received' },
      'request-1'
    )

    expect(result).toMatchObject({
      success: false,
      statusCode: 500,
      error: 'Internal server error',
    })
    expect(mockReleaseExecutionSlot).toHaveBeenCalledWith('generated-execution-id')
  })

  it('propagates transient admission status without enqueueing or inline retry', async () => {
    mockPreprocessExecution.mockResolvedValueOnce({
      success: false,
      error: {
        message: 'Usage admission unavailable',
        statusCode: 503,
        code: ADMISSION_ERROR_CODE.RESERVATION_INFRASTRUCTURE,
        retryable: true,
        cause: { code: ADMISSION_ERROR_CODE.RESERVATION_INFRASTRUCTURE },
      },
    })

    const result = await processPolledWebhookEvent(
      makeWebhookRecord(foundWebhook),
      makeWorkflowRecord(foundWorkflow),
      { event: 'message.received' },
      'request-1'
    )

    expect(result).toMatchObject({
      success: false,
      statusCode: 503,
      error: 'Usage admission unavailable',
      code: ADMISSION_ERROR_CODE.RESERVATION_INFRASTRUCTURE,
      retryable: true,
      retryAfterSeconds: ADMISSION_RETRY_AFTER_SECONDS,
    })
    expect(mockPreprocessExecution).toHaveBeenCalledOnce()
    expect(mockEnqueue).not.toHaveBeenCalled()
  })
})

describe('parseWebhookBody', () => {
  const parse = async (request: NextRequest) => {
    const result = await parseWebhookBody(request, 'req-1')
    if (result instanceof Response) throw new Error(`unexpected ${result.status} response`)
    return result
  }

  it('flattens a multipart body, as Jotform posts submissions', async () => {
    const form = new FormData()
    form.set('formID', '231504059977966')
    form.set('submissionID', '5678')
    form.set('rawRequest', '{"q4_email":"bart@example.com"}')

    const result = await parse(
      new NextRequest('http://localhost:3000/api/webhooks/trigger/jotform-path', {
        method: 'POST',
        body: form,
      })
    )

    expect(result.body).toEqual({
      formID: '231504059977966',
      submissionID: '5678',
      rawRequest: '{"q4_email":"bart@example.com"}',
    })
  })

  it('still rejects a body that matches no supported content type', async () => {
    const response = await parseWebhookBody(
      new NextRequest('http://localhost:3000/api/webhooks/trigger/jotform-path', {
        method: 'POST',
        body: 'not json',
        headers: { 'content-type': 'application/json' },
      }),
      'req-1'
    )

    expect(response).toBeInstanceOf(Response)
    expect((response as Response).status).toBe(400)
  })
})

describe('handleProviderChallenges method gating', () => {
  /**
   * `getProviderHandler` is mocked module-wide here, so every provider in the challenge list
   * resolves to the same stub. That is what this test wants: the behavior under test is the gate
   * in `handleProviderChallenges`, not any one provider's matching logic.
   */
  const challenge = (method: string, challengeMethods?: readonly string[]) => {
    const handleChallenge = vi.fn(() => new NextResponse('answered', { status: 200 }))
    mockProviderHandler.current = challengeMethods
      ? { handleChallenge, challengeMethods }
      : { handleChallenge }

    return {
      handleChallenge,
      response: handleProviderChallenges(
        {},
        new NextRequest('http://localhost:3000/api/webhooks/trigger/abc', { method }),
        'req-1',
        'abc'
      ),
    }
  }

  it('runs a handler that declares nothing on POST', async () => {
    const { handleChallenge, response } = challenge('POST')

    expect((await response)?.status).toBe(200)
    expect(handleChallenge).toHaveBeenCalledOnce()
  })

  /**
   * The regression this gate exists for: a challenge handler matching on payload shape alone runs
   * before the webhook lookup, so on a method its provider never uses it would answer a delivery
   * addressed to whoever actually owns the path.
   */
  it.each(['GET', 'PUT', 'PATCH', 'DELETE'])(
    'does not run a handler that declares nothing on a %s delivery',
    async (method) => {
      const { handleChallenge, response } = challenge(method)

      await expect(response).resolves.toBeNull()
      expect(handleChallenge).not.toHaveBeenCalled()
    }
  )

  it('does not run a declaring handler on a method outside its list', async () => {
    const { handleChallenge, response } = challenge('DELETE', ['GET', 'POST'])

    await expect(response).resolves.toBeNull()
    expect(handleChallenge).not.toHaveBeenCalled()
  })
})

describe('verifyProviderAuth env-referenced secrets', () => {
  const PLACEHOLDER = '{{WEBHOOK_SECRET}}'

  const verifyAuth = vi.fn(
    ({ request, providerConfig }: { request: Request; providerConfig: Record<string, unknown> }) =>
      request.headers.get('authorization') === `Bearer ${providerConfig.token}`
        ? null
        : new NextResponse('Unauthorized', { status: 401 })
  )

  const deliver = (
    bearer: string,
    providerConfig: Record<string, unknown> = { token: PLACEHOLDER }
  ) =>
    verifyProviderAuth(
      { id: 'webhook-1', provider: 'generic', providerConfig } as never,
      { id: 'workflow-1', userId: 'owner-1', workspaceId: 'workspace-1' } as never,
      new NextRequest('http://localhost:3000/api/webhooks/trigger/abc', {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}` },
      }),
      '{}',
      'req-1'
    )

  beforeAll(async () => {
    const actual = await vi.importActual<typeof import('@/executor/utils/reference-validation')>(
      '@/executor/utils/reference-validation'
    )
    vi.mocked(resolveEnvVarReferences).mockImplementation(actual.resolveEnvVarReferences)
  })

  afterAll(() => {
    vi.mocked(resolveEnvVarReferences).mockImplementation((value) => value)
  })

  beforeEach(() => {
    verifyAuth.mockClear()
    mockResolveBackgroundWebhookEnv.mockReset()
    mockProviderHandler.current = { verifyAuth }
  })

  it('authenticates with the resolved secret, read through the background webhook env', async () => {
    mockResolveBackgroundWebhookEnv.mockImplementation(async (owner, workspaceId) =>
      owner.userId === 'owner-1' && workspaceId === 'workspace-1'
        ? { WEBHOOK_SECRET: 'correct-horse' }
        : {}
    )

    await expect(deliver('correct-horse')).resolves.toBeNull()
  })

  it('rejects the literal placeholder when the referenced variable no longer exists', async () => {
    mockResolveBackgroundWebhookEnv.mockResolvedValue({})

    expect((await deliver(PLACEHOLDER))?.status).toBe(401)
  })

  it('ignores unresolved braces in a field auth never reads', async () => {
    mockResolveBackgroundWebhookEnv.mockResolvedValue({ WEBHOOK_SECRET: 'correct-horse' })

    const providerConfig = { token: PLACEHOLDER, responseBody: '{"greeting": "{{name}}"}' }
    await expect(deliver('correct-horse', providerConfig)).resolves.toBeNull()
  })

  it('rejects the literal placeholder when the env cannot be loaded', async () => {
    mockResolveBackgroundWebhookEnv.mockRejectedValue(new Error('Access denied to workspace'))

    expect((await deliver(PLACEHOLDER))?.status).toBe(500)
  })
  describe('a sealed secret that did not open', () => {
    const UNOPENED = `enc:v1:00000000:${'0'.repeat(24)}::${'0'.repeat(32)}`
    /** Like Telegram's handler: a token outside its own format is treated as no token at all. */
    const skipsAuthWithoutAWellFormedToken = vi.fn(
      ({
        request,
        providerConfig,
      }: {
        request: Request
        providerConfig: Record<string, unknown>
      }) => {
        const token = providerConfig.secretToken
        if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+$/.test(token)) return null
        return request.headers.get('authorization') === `Bearer ${token}`
          ? null
          : new NextResponse('Unauthorized', { status: 401 })
      }
    )

    beforeEach(() => {
      mockProviderHandler.current = { verifyAuth: skipsAuthWithoutAWellFormedToken }
    })

    it('rejects instead of treating the envelope as an absent secret', async () => {
      expect((await deliver('anything', { secretToken: UNOPENED }))?.status).toBe(401)
    })

    it('ignores an envelope in a field auth never reads', async () => {
      const providerConfig = { secretToken: 'well-formed', note: UNOPENED }
      await expect(deliver('well-formed', providerConfig)).resolves.toBeNull()
    })
  })
})
