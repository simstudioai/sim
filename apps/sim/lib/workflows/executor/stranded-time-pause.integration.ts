/**
 * A timed wait that comes due while it cannot be admitted, against real PostgreSQL: a usage limit
 * or a short outage keeps the wait scheduled for the poller instead of stranding it, a refusal
 * that will not clear strands it once and tells the workspace once with a link to resume it (or
 * without one when no public base URL is configured), a person's refused resume is never queued
 * twice, the resume page shows a wait with why Sim is not resuming it and offers Resume only to
 * editors, and a person can resume a due wait by hand but never skip one that is not due.
 */
import { db } from '@sim/db'
import {
  pausedExecutions,
  permissions,
  resumeQueue,
  user,
  webhook,
  workflow,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import {
  executionPreprocessingMock,
  executionPreprocessingMockFns,
} from '@sim/testing/mocks/execution-preprocessing.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import {
  webhooksProcessorMock,
  webhooksProcessorMockFns,
} from '@sim/testing/mocks/webhooks-processor.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest'
import { ADMISSION_REJECTION_CODE } from '@/lib/core/admission/rejection'
import { getExecutionSignalHub } from '@/lib/execution/signal'
import { resumeWorkflowRun } from '@/lib/workflows/application/resume-run'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'
import {
  type AutomaticResumeFailureKind,
  MAX_USAGE_LIMITED_RESUME_ADMISSION_RETRIES,
} from '@/lib/workflows/executor/resume-policy'
import { readResumePageAccess } from '@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-page-access'
import { GET as getPauseContext } from '@/app/api/resume/[workflowId]/[executionId]/[contextId]/route'
import { GET as getResumeExecution } from '@/app/api/resume/[workflowId]/[executionId]/route'
import { GET as pollDueWaits } from '@/app/api/resume/poll/route'
import type { ExecutionResumer } from '@/executor/types'

vi.hoisted(() => {
  process.env.CRON_SECRET = 'stranded-wait-cron-secret'
})
/** Admission, event delivery and the session are the edges; the routes, poller, manager and event matching are real. */
vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/execution/preprocessing', () => executionPreprocessingMock)
vi.mock('@/lib/webhooks/processor', () => webhooksProcessorMock)

const { mockPreprocessExecution } = executionPreprocessingMockFns
const { mockProcessPolledWebhookEvent: deliverEvent } = webhooksProcessorMockFns

const ownerId = generateId()
const readerId = generateId()
const outsiderId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const subscriberId = generateId()
const stateSnapshotId = generateId()
const HOUR_MS = 60 * 60 * 1000

async function pausedWait(
  resumeAt: Date,
  retryCount = 0,
  { pauseKind = 'time', trigger = 'api' }: { pauseKind?: 'time' | 'human'; trigger?: string } = {}
) {
  const id = generateId()
  const executionId = generateId()
  await db.insert(workflowExecutionLogs).values({
    id: generateId(),
    workflowId,
    workspaceId,
    executionId,
    stateSnapshotId,
    level: 'info',
    status: 'paused',
    trigger,
    startedAt: new Date(),
  })
  const billingAttribution = {
    actorUserId: ownerId,
    workspaceId,
    organizationId: null,
    billedAccountUserId: ownerId,
    billingEntity: { type: 'user', id: ownerId },
    billingPeriod: { start: '2026-07-01T00:00:00.000Z', end: '2026-08-01T00:00:00.000Z' },
    payerSubscription: null,
  }
  await db.insert(pausedExecutions).values({
    id,
    workflowId,
    executionId,
    executionSnapshot: {
      snapshot: JSON.stringify({
        metadata: {
          requestId: generateId(),
          workflowId,
          executionId,
          workspaceId,
          userId: ownerId,
          billingAttribution,
          triggerType: 'api',
          startTime: new Date().toISOString(),
        },
        workflow: { version: '1', blocks: [], connections: [] },
        input: {},
        workflowVariables: {},
        selectedOutputs: [],
      }),
      triggerIds: [],
    },
    pausePoints: {
      wait: {
        contextId: 'wait',
        blockId: 'wait',
        pauseKind,
        resumeAt: resumeAt.toISOString(),
        registeredAt: new Date().toISOString(),
        resumeStatus: 'paused',
        snapshotReady: true,
        response: {},
      },
    },
    totalPauseCount: 1,
    automaticResumeRetryCount: retryCount,
    status: 'paused',
    nextResumeAt: resumeAt,
    metadata: {
      executorUserId: ownerId,
      workspaceId,
      billingAttribution,
    },
  })
  return { id, executionId }
}

async function readRow(id: string) {
  const [row] = await db.select().from(pausedExecutions).where(eq(pausedExecutions.id, id))
  return row
}

async function resumeStatusOf(id: string) {
  const [row] = await db
    .select({
      status: sql<string>`${pausedExecutions.pausePoints}->'wait'->>'resumeStatus'`,
    })
    .from(pausedExecutions)
    .where(eq(pausedExecutions.id, id))
  return row.status
}

async function entryStatusOf(entryId: string) {
  const [entry] = await db
    .select({ status: resumeQueue.status })
    .from(resumeQueue)
    .where(eq(resumeQueue.id, entryId))
  return entry.status
}

type PausedFixture = Awaited<ReturnType<typeof pausedWait>>

/** Claims the pause the way the timer does, or a person when `resumedBy` is given. */
async function claim(pause: PausedFixture, resumedBy?: ExecutionResumer) {
  const result = await PauseResumeManager.enqueueOrStartResume({
    executionId: pause.executionId,
    workflowId,
    contextId: 'wait',
    resumeInput: {},
    userId: ownerId,
    resumedBy,
  })
  if (result.status !== 'starting') throw new Error('Expected the resume to start')
  return result.resumeEntryId
}

function refuse(
  pause: PausedFixture,
  resumeEntryId: string,
  failure: AutomaticResumeFailureKind,
  callerReportsRefusal = false
) {
  return PauseResumeManager.markResumeAttemptFailed({
    resumeEntryId,
    pausedExecutionId: pause.id,
    parentExecutionId: pause.executionId,
    contextId: 'wait',
    failureReason: 'Resume refused',
    preserveForRetry: true,
    failure,
    callerReportsRefusal,
  })
}

function poll() {
  return pollDueWaits(
    createMockRequest({
      url: 'http://localhost/api/resume/poll',
      headers: { authorization: 'Bearer stranded-wait-cron-secret' },
    }),
    { params: Promise.resolve({}) }
  )
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [ownerId, readerId, outsiderId].map((id) => ({
      id,
      name: 'Stranded wait fixture',
      email: `${id}@stranded-wait.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Stranded wait fixture',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(permissions).values([
    {
      id: generateId(),
      userId: ownerId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
    },
    {
      id: generateId(),
      userId: readerId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'read',
    },
  ])
  await db.insert(workflow).values(
    [workflowId, subscriberId].map((id) => ({
      id,
      userId: ownerId,
      workspaceId,
      name: `Stranded wait fixture ${id}`,
      isDeployed: id === subscriberId,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(webhook).values({
    id: generateId(),
    workflowId: subscriberId,
    blockId: 'trigger',
    path: subscriberId,
    provider: 'sim',
    providerConfig: { eventType: 'execution_error' },
  })
  await db
    .insert(workflowExecutionSnapshots)
    .values({ id: stateSnapshotId, workflowId, stateHash: stateSnapshotId, stateData: {} })
})

afterAll(async () => {
  await db.delete(workflowExecutionLogs).where(eq(workflowExecutionLogs.workspaceId, workspaceId))
  await db
    .delete(workflowExecutionSnapshots)
    .where(eq(workflowExecutionSnapshots.id, stateSnapshotId))
  await db.delete(workflow).where(eq(workflow.workspaceId, workspaceId))
  await db.delete(permissions).where(eq(permissions.entityId, workspaceId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, [ownerId, readerId, outsiderId]))
})

beforeEach(async () => {
  await db.delete(pausedExecutions).where(eq(pausedExecutions.workflowId, workflowId))
  deliverEvent.mockReset().mockResolvedValue({ success: true })
})

describe('a due timed wait that is not admitted', () => {
  it('stays scheduled while the workspace is over its usage limit', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))
    const before = Date.now()
    mockPreprocessExecution.mockResolvedValueOnce({
      success: false,
      error: {
        message: 'Usage limit exceeded',
        statusCode: 402,
        code: ADMISSION_REJECTION_CODE.USAGE_LIMIT_EXCEEDED,
      },
    })

    expect((await poll()).status).toBe(200)

    const row = await readRow(wait.id)
    const retryAt = row.nextResumeAt?.getTime() ?? 0
    expect(retryAt).toBeGreaterThan(before)
    expect(retryAt).toBeLessThanOrEqual(before + HOUR_MS)
    expect(row.automaticResumeRetryCount).toBe(1)
    expect(row.metadata).toMatchObject({ automaticResumeWaiting: { state: 'waiting' } })
    expect(deliverEvent).not.toHaveBeenCalled()
  })

  it('keeps retrying an outage after the third failed try', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000), 3)

    await PauseResumeManager.setAutomaticResumeWaiting({
      pausedExecutionId: wait.id,
      contextId: 'wait',
      reason: 'Service overloaded',
      failure: 'transient',
    })

    const row = await readRow(wait.id)
    expect(row.nextResumeAt).not.toBeNull()
    expect(row.automaticResumeRetryCount).toBe(4)
    expect(row.metadata).toMatchObject({ automaticResumeWaiting: { state: 'waiting' } })
  })

  it('strands on a refusal that will not clear, telling the workspace once', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))

    for (let attempt = 0; attempt < 2; attempt++) {
      await PauseResumeManager.setAutomaticResumeWaiting({
        pausedExecutionId: wait.id,
        contextId: 'wait',
        reason: 'Account suspended',
        failure: 'permanent',
      })
    }

    const row = await readRow(wait.id)
    expect(row.nextResumeAt).toBeNull()
    expect(row.metadata).toMatchObject({
      automaticResumeWaiting: { state: 'intervention_required' },
    })
    expect(deliverEvent).toHaveBeenCalledOnce()
    expect(deliverEvent.mock.calls[0][0]).toMatchObject({ workflowId: subscriberId })
    expect(deliverEvent.mock.calls[0][2]).toMatchObject({
      event: 'execution_error',
      workflowId,
      runId: wait.executionId,
      finalOutput: { error: expect.stringContaining('Account suspended') },
      resumeUrl: `http://localhost:3000/resume/${workflowId}/${wait.executionId}?contextId=wait`,
    })
  })

  it('still tells the workspace when no public base URL is configured, without a resume link', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))

    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
    try {
      await PauseResumeManager.setAutomaticResumeWaiting({
        pausedExecutionId: wait.id,
        contextId: 'wait',
        reason: 'Account suspended',
        failure: 'permanent',
      })
    } finally {
      vi.unstubAllEnvs()
    }

    expect(deliverEvent).toHaveBeenCalledOnce()
    expect(deliverEvent.mock.calls[0][2]).toMatchObject({
      event: 'execution_error',
      runId: wait.executionId,
      resumeUrl: null,
    })
  })

  it('tells the workspace a fixed reason when reading the run throws', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))
    const value = 'sk-12345'
    await db
      .update(pausedExecutions)
      .set({ metadata: {}, executionSnapshot: { snapshot: value, triggerIds: [] } })
      .where(eq(pausedExecutions.id, wait.id))

    expect((await poll()).status).toBe(200)

    expect(deliverEvent).toHaveBeenCalledOnce()
    const event = JSON.stringify(deliverEvent.mock.calls)
    expect(event).toContain('Legacy paused execution snapshot could not be read')
    expect(event).not.toContain(value)
  })

  it('stores and tells the workspace a fixed reason when admission throws', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))
    mockPreprocessExecution.mockRejectedValueOnce(new Error('Failed query: params sk-12345'))

    expect((await poll()).status).toBe(200)

    const reason =
      'Automatic resume requires manual intervention: Sim could not check whether this run can resume'
    const row = await readRow(wait.id)
    expect(row.metadata).toMatchObject({ automaticResumeWaiting: { reason, message: reason } })
    expect(JSON.stringify([row.metadata, row.pausePoints])).not.toContain('sk-12345')
    expect(deliverEvent).toHaveBeenCalledOnce()
    const event = JSON.stringify(deliverEvent.mock.calls)
    expect(event).toContain(reason)
    expect(event).not.toContain('sk-12345')
  })

  it('reports nothing for a run the Sim trigger started, so subscribers cannot loop', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000), 0, { trigger: 'sim' })

    await PauseResumeManager.setAutomaticResumeWaiting({
      pausedExecutionId: wait.id,
      contextId: 'wait',
      reason: 'Account suspended',
      failure: 'permanent',
    })

    expect((await readRow(wait.id)).nextResumeAt).toBeNull()
    expect(deliverEvent).not.toHaveBeenCalled()
  })

  it('reports nothing when a person resumed the wait while the timer was being refused', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))
    const entryId = await claim(wait, { subjectUserId: ownerId })

    await PauseResumeManager.setAutomaticResumeWaiting({
      pausedExecutionId: wait.id,
      contextId: 'wait',
      reason: 'Account suspended',
      failure: 'permanent',
    })

    expect(await resumeStatusOf(wait.id)).toBe('resuming')
    expect(await entryStatusOf(entryId)).toBe('claimed')
    expect(deliverEvent).not.toHaveBeenCalled()
  })
})

describe('a resume run that is refused', () => {
  it('queues a usage-limited timed wait again instead of stranding it', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))
    const entryId = await claim(wait)

    await refuse(wait, entryId, 'usage_limited')

    expect((await readRow(wait.id)).nextResumeAt).not.toBeNull()
    expect(await resumeStatusOf(wait.id)).toBe('queued')
    expect(await entryStatusOf(entryId)).toBe('pending')
    expect(deliverEvent).not.toHaveBeenCalled()
  })

  it('queues a timed wait again when Redis is unreachable as it starts', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))
    const started = await PauseResumeManager.enqueueOrStartResume({
      executionId: wait.executionId,
      workflowId,
      contextId: 'wait',
      resumeInput: {},
      userId: ownerId,
    })
    if (started.status !== 'starting') throw new Error('Expected the resume to start')
    const subscribe = vi
      .spyOn(getExecutionSignalHub(), 'subscribe')
      .mockRejectedValueOnce(new Error('Redis subscriber connection ended'))

    try {
      await expect(PauseResumeManager.startResumeExecution(started)).rejects.toMatchObject({
        statusCode: 503,
      })
    } finally {
      subscribe.mockRestore()
    }

    expect((await readRow(wait.id)).nextResumeAt).not.toBeNull()
    expect(await resumeStatusOf(wait.id)).toBe('queued')
    expect(await entryStatusOf(started.resumeEntryId)).toBe('pending')
  })

  it('gives an outage its own retries after a long usage-limit wait', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000), 500)
    await PauseResumeManager.setAutomaticResumeWaiting({
      pausedExecutionId: wait.id,
      contextId: 'wait',
      reason: 'Usage limit exceeded',
      failure: 'usage_limited',
    })
    const entryId = await claim(wait)

    await refuse(wait, entryId, 'transient')

    const row = await readRow(wait.id)
    expect(row.nextResumeAt).not.toBeNull()
    expect(row.automaticResumeRetryCount).toBe(1)
  })

  it.each([
    { told: true, title: 'says nothing when the caller reports the refusal', events: 0 },
    { told: false, title: 'reports it when the attempt ran in the background', events: 1 },
  ])("never queues a person's resume over the usage limit, and $title", async (scenario) => {
    const pause = await pausedWait(new Date(Date.now() - 1000), 0, { pauseKind: 'human' })
    const entryId = await claim(pause, { subjectUserId: ownerId })

    await refuse(pause, entryId, 'usage_limited', scenario.told)

    expect((await readRow(pause.id)).nextResumeAt).toBeNull()
    expect(await resumeStatusOf(pause.id)).toBe('paused')
    expect(deliverEvent).toHaveBeenCalledTimes(scenario.events)
  })

  it("starts a person's queued resume on its own retries", async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000), 80)
    await db.insert(resumeQueue).values({
      id: generateId(),
      pausedExecutionId: wait.id,
      parentExecutionId: wait.executionId,
      newExecutionId: generateId(),
      contextId: 'another-branch',
      status: 'claimed',
      queuedAt: new Date(),
    })

    const result = await PauseResumeManager.enqueueOrStartResume({
      executionId: wait.executionId,
      workflowId,
      contextId: 'wait',
      resumeInput: {},
      userId: ownerId,
      resumedBy: { subjectUserId: ownerId },
    })

    expect(result.status).toBe('queued')
    expect((await readRow(wait.id)).automaticResumeRetryCount).toBe(0)
  })

  it("holds a person's resume through an outage as one entry, and reports it if that gives up", async () => {
    const pause = await pausedWait(new Date(Date.now() - 1000), 0, { pauseKind: 'human' })
    const entryId = await claim(pause, { subjectUserId: ownerId })
    await refuse(pause, entryId, 'transient')

    await expect(claim(pause, { subjectUserId: ownerId })).rejects.toMatchObject({
      statusCode: 409,
    })
    const entries = await db
      .select({ id: resumeQueue.id, status: resumeQueue.status })
      .from(resumeQueue)
      .where(eq(resumeQueue.pausedExecutionId, pause.id))
    expect(entries).toEqual([{ id: entryId, status: 'pending' }])

    await refuse(pause, entryId, 'permanent')

    expect(await resumeStatusOf(pause.id)).toBe('paused')
    expect(deliverEvent).toHaveBeenCalledOnce()
  })
})

describe('the resume page', () => {
  beforeEach(() => {
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: ownerId },
      session: { id: generateId() },
    })
  })

  /** The two reads the resume page makes, over their routes. */
  async function readForResumePage(wait: PausedFixture, includeTimePauses = true) {
    const { executionId } = wait
    const url = `http://localhost:3000/api/resume/${workflowId}/${executionId}`
    const query = includeTimePauses ? '?includeTimePauses=true' : ''
    const [execution, context] = await Promise.all([
      getResumeExecution(new NextRequest(`${url}${query}`), {
        params: Promise.resolve({ workflowId, executionId }),
      }),
      getPauseContext(new NextRequest(`${url}/wait${query}`), {
        params: Promise.resolve({ workflowId, executionId, contextId: 'wait' }),
      }),
    ])
    return { execution, context }
  }

  it.each([
    {
      failure: 'usage_limited',
      reason: 'Usage limit exceeded',
      retryCount: MAX_USAGE_LIMITED_RESUME_ADMISSION_RETRIES,
      state: 'intervention_required',
    },
    { failure: 'transient', reason: 'Service overloaded', retryCount: 0, state: 'waiting' },
  ] as const)(
    'shows a due wait with why Sim is not resuming it: $state after $failure',
    async ({ failure, reason, retryCount, state }) => {
      const wait = await pausedWait(new Date(Date.now() - 1000), retryCount)
      await PauseResumeManager.setAutomaticResumeWaiting({
        pausedExecutionId: wait.id,
        contextId: 'wait',
        reason,
        failure,
      })

      const { execution, context } = await readForResumePage(wait)

      const shown = { contextId: 'wait', isDue: true, automaticResume: { state, reason, failure } }
      expect((await execution.json()).pausePoints).toEqual([expect.objectContaining(shown)])
      expect((await context.json()).pausePoint).toMatchObject(shown)
    }
  )

  it('shows a wait that is not due as not due, and hides timed waits from a read that does not ask for them', async () => {
    const wait = await pausedWait(new Date(Date.now() + HOUR_MS))

    const asked = await readForResumePage(wait)
    expect((await asked.context.json()).pausePoint).toMatchObject({
      isDue: false,
      automaticResume: null,
    })
    const unasked = await readForResumePage(wait, false)
    expect([unasked.execution.status, unasked.context.status]).toEqual([404, 404])
  })
})

describe('who the resume page lets resume', () => {
  function accessOf(userId: string, wait: PausedFixture) {
    return readResumePageAccess(createSessionPrincipal({ userId, sessionId: generateId() }), {
      workflowId,
      executionId: wait.executionId,
    })
  }

  it.each([
    { member: 'an editor', userId: ownerId, resumeRefusal: null },
    {
      member: 'a member who can only read',
      userId: readerId,
      resumeRefusal: 'You need edit access to resume this run.',
    },
  ])('shows $member the run, and whether they can resume it', async ({ userId, resumeRefusal }) => {
    const wait = await pausedWait(new Date(Date.now() - 1000))

    expect(await accessOf(userId, wait)).toEqual({ canRead: true, resumeRefusal })
  })

  it('shows a viewer the read refuses nothing, even when checking a resume would fail', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))
    // A resume recorded under another workflow's pause binds this run to two workflows, which
    // fails resolving the run for a resume check.
    const otherPauseId = generateId()
    await db.insert(pausedExecutions).values({
      id: otherPauseId,
      workflowId: subscriberId,
      executionId: generateId(),
      executionSnapshot: { snapshot: '{}', triggerIds: [] },
      pausePoints: {},
      totalPauseCount: 0,
      status: 'paused',
    })
    await db.insert(resumeQueue).values({
      id: generateId(),
      pausedExecutionId: otherPauseId,
      parentExecutionId: generateId(),
      newExecutionId: wait.executionId,
      contextId: 'wait',
    })

    try {
      expect(await accessOf(outsiderId, wait)).toEqual({ canRead: false })
      await expect(accessOf(ownerId, wait)).rejects.toThrow('conflicting canonical workflow')
    } finally {
      await db.delete(pausedExecutions).where(eq(pausedExecutions.id, otherPauseId))
    }
  })
})

describe('resuming a timed wait by hand', () => {
  let startResume: MockInstance<typeof PauseResumeManager.startResumeExecution>

  beforeEach(() => {
    startResume = vi
      .spyOn(PauseResumeManager, 'startResumeExecution')
      .mockResolvedValue({ success: true, output: {}, logs: [] })
    mockPreprocessExecution.mockResolvedValueOnce({ success: true, actorUserId: ownerId })
  })

  afterEach(() => {
    startResume.mockRestore()
    mockPreprocessExecution.mockReset()
  })

  function resumeByHand(wait: PausedFixture) {
    return resumeWorkflowRun.execute({
      principal: createSessionPrincipal({ userId: ownerId, sessionId: generateId() }),
      input: {
        workflowId,
        runId: wait.executionId,
        contextId: 'wait',
        resumeInput: { injected: true },
        surface: 'v2',
      },
    })
  }

  it('resumes a due wait in a run with no approval, with no input', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))

    expect(await resumeByHand(wait)).toMatchObject({ kind: 'started' })

    expect(startResume).toHaveBeenCalledWith(expect.objectContaining({ resumeInput: {} }))
    expect(await resumeStatusOf(wait.id)).toBe('resuming')
  })

  it('refuses a wait that is not due yet', async () => {
    const wait = await pausedWait(new Date(Date.now() + HOUR_MS))

    await expect(resumeByHand(wait)).rejects.toMatchObject({ statusCode: 400 })

    expect(startResume).not.toHaveBeenCalled()
    expect(await resumeStatusOf(wait.id)).toBe('paused')
  })
})
