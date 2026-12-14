/**
 * What readers of a run see after a resume of it failed, against real PostgreSQL and through the
 * real routes: a reason Sim wrote as it is, and a fixed message in place of any other error, whose
 * text can repeat a value the run resolved. The error itself is in the run log, redacted.
 */
import { db } from '@sim/db'
import {
  asyncJobs,
  pausedExecutions,
  permissions,
  resumeQueue,
  user,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
  workspaceEnvironment,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { authMock, authMockFns } from '@sim/testing'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { encryptSecret } from '@/lib/core/security/encryption'
import { executeWorkflowOperation } from '@/lib/workflows/application/execute-workflow'
import { readWorkflowRun } from '@/lib/workflows/application/read-workflow-run'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'
import {
  RESUME_FAILED_REASON,
  RESUME_UNRECORDED_FAILURE,
} from '@/lib/workflows/executor/resume-policy'
import { GET as getJobStatus } from '@/app/api/jobs/[jobId]/route'
import {
  GET as getPauseContext,
  POST as resumePauseContext,
} from '@/app/api/resume/[workflowId]/[executionId]/[contextId]/route'
import { GET as getResumeExecution } from '@/app/api/resume/[workflowId]/[executionId]/route'
import { GET as getPausedExecution } from '@/app/api/workflows/[id]/paused/[executionId]/route'
import { GET as listPausedExecutions } from '@/app/api/workflows/[id]/paused/route'

vi.mock('@/lib/auth', () => authMock)

const ownerId = generateId()
const readerId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const SECRET = `resolved-secret-${generateId()}`
const CONTEXT_ID = 'approval'
/** The start of the reason the API documents for a wait Sim gave up on. */
const GAVE_UP_PREFIX = 'Automatic resume requires manual intervention: '
const USAGE_LIMIT =
  'Usage limit exceeded: $12.00 of $10.00 used. Please upgrade your plan to continue.'

function block(id: string, type: string, subBlocks: Record<string, unknown>) {
  return {
    id,
    type,
    name: id,
    enabled: true,
    position: { x: 0, y: 0 },
    outputs: {},
    subBlocks: Object.fromEntries(
      Object.entries(subBlocks).map(([key, value]) => [
        key,
        { id: key, type: 'short-input', value },
      ])
    ),
  }
}

/** The block after the approval fails on its first request, and its error repeats the address. */
const deployedState = {
  blocks: {
    start: block('start', 'start_trigger', {}),
    [CONTEXT_ID]: block(CONTEXT_ID, 'human_in_the_loop', {}),
    request: block('request', 'api', { url: 'ftp://{{API_KEY}}', method: 'GET' }),
  },
  edges: [
    { id: 'start-approval', source: 'start', target: CONTEXT_ID },
    { id: 'approval-request', source: CONTEXT_ID, target: 'request' },
  ],
  loops: {},
  parallels: {},
  variables: {},
}

function signInAs(userId: string) {
  authMockFns.mockGetSession.mockResolvedValue({
    user: { id: userId },
    session: { id: 'session-fixture' },
  })
}

async function pausedRun(): Promise<string> {
  const result = await executeWorkflowOperation.execute({
    principal: createSessionPrincipal({ userId: ownerId, sessionId: generateId() }),
    input: {
      workflowId,
      requestId: generateId(),
      input: {},
      mode: 'sync',
      requestHeaders: new Headers(),
    },
  })
  if (!result.ok || !('status' in result)) throw new Error('Expected a settled sync run')
  expect(result.status).toBe('paused')
  const { executionId } = result
  await vi.waitFor(
    async () => {
      const rows = await db
        .select({ id: pausedExecutions.id })
        .from(pausedExecutions)
        .where(eq(pausedExecutions.executionId, executionId))
      expect(rows).toHaveLength(1)
    },
    { timeout: 20_000, interval: 250 }
  )
  return executionId
}

/** Resumes the run over HTTP as its owner and waits for the attempt to fail. */
async function failedResume(executionId: string) {
  signInAs(ownerId)
  const response = await resumePauseContext(
    createMockRequest({
      method: 'POST',
      url: `/api/resume/${workflowId}/${executionId}/${CONTEXT_ID}`,
      body: { input: { approved: true } },
    }),
    createRouteContext({ workflowId, executionId, contextId: CONTEXT_ID })
  )
  expect(response.status).toBe(200)
  return settledAttempt(executionId)
}

async function settledAttempt(executionId: string) {
  return vi.waitFor(
    async () => {
      const [entry] = await db
        .select()
        .from(resumeQueue)
        .where(eq(resumeQueue.parentExecutionId, executionId))
      expect(entry?.status).toBe('failed')
      return entry
    },
    { timeout: 20_000, interval: 250 }
  )
}

/** Every paused-run read, as a member who can only read the workspace. */
async function readEverywhere(executionId: string, attemptId = executionId) {
  signInAs(readerId)
  const pausedPath = `/api/workflows/${workflowId}/paused`
  const resumePath = `/api/resume/${workflowId}/${executionId}`
  const responses = await Promise.all([
    listPausedExecutions(
      createMockRequest({ url: pausedPath }),
      createRouteContext({ id: workflowId })
    ),
    getPausedExecution(
      createMockRequest({ url: `${pausedPath}/${executionId}` }),
      createRouteContext({ id: workflowId, executionId })
    ),
    getResumeExecution(
      createMockRequest({ url: resumePath }),
      createRouteContext({ workflowId, executionId })
    ),
    getPauseContext(
      createMockRequest({ url: `${resumePath}/${CONTEXT_ID}` }),
      createRouteContext({ workflowId, executionId, contextId: CONTEXT_ID })
    ),
  ])
  for (const response of responses) expect(response.status).toBe(200)
  const bodies = await Promise.all(responses.map((response) => response.json()))
  const [run, attempt] = await Promise.all(
    [executionId, attemptId].map((runId) =>
      readWorkflowRun.execute({
        principal: createSessionPrincipal({ userId: readerId, sessionId: generateId() }),
        input: { workflowId, runId, includeOutput: true, selectedOutputs: [] },
      })
    )
  )
  return { context: bodies[3], run, attempt, text: JSON.stringify([bodies, run, attempt]) }
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [ownerId, readerId].map((id) => ({
      id,
      name: 'Resume reason fixture',
      email: `${id}@resume-reason.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Resume reason fixture',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(permissions).values(
    [ownerId, readerId].map((userId) => ({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: userId === ownerId ? ('admin' as const) : ('read' as const),
    }))
  )
  await db.insert(workspaceEnvironment).values({
    id: generateId(),
    workspaceId,
    variables: { API_KEY: (await encryptSecret(SECRET)).encrypted },
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'Resume reason fixture',
    isDeployed: true,
    deployedAt: now,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(workflowDeploymentVersion).values({
    id: generateId(),
    workflowId,
    version: 1,
    state: deployedState,
    isActive: true,
  })
})

afterAll(async () => {
  await db.delete(pausedExecutions).where(eq(pausedExecutions.workflowId, workflowId))
  await db.delete(workflowExecutionLogs).where(eq(workflowExecutionLogs.workflowId, workflowId))
  await db
    .delete(workflowExecutionSnapshots)
    .where(eq(workflowExecutionSnapshots.workflowId, workflowId))
  await db.delete(permissions).where(eq(permissions.entityId, workspaceId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, [ownerId, readerId]))
})

describe('reads of a run whose resume failed', () => {
  it.each([
    {
      job: 'failed, with the thrown text',
      status: 'failed',
      error: `Request to ${SECRET} failed`,
      returned: RESUME_FAILED_REASON,
    },
    { job: 'failed, with no error', status: 'failed', error: null, returned: RESUME_FAILED_REASON },
    { job: 'cancelled', status: 'cancelled', error: 'Cancelled', returned: 'Cancelled' },
  ])(
    'returns a fixed error from a background resume job: $job',
    async ({ status, error, returned }) => {
      const jobId = generateId()
      await db.insert(asyncJobs).values({
        id: jobId,
        type: 'resume-execution',
        payload: {},
        status,
        error,
        metadata: { workflowId, workspaceId, userId: ownerId },
      })
      signInAs(readerId)

      const response = await getJobStatus(
        createMockRequest({ url: `/api/jobs/${jobId}` }),
        createRouteContext({ jobId })
      )

      expect(await response.json()).toMatchObject({ status, error: returned })
      await db.delete(asyncJobs).where(eq(asyncJobs.id, jobId))
    }
  )

  it('returns a fixed reason for a block error, which the run log holds redacted', async () => {
    const executionId = await pausedRun()
    const entry = await failedResume(executionId)

    const reads = await readEverywhere(executionId, entry.newExecutionId)

    expect(reads.text).not.toContain(SECRET)
    expect(reads.context.pausePoint.latestResumeEntry.failureReason).toBe(RESUME_FAILED_REASON)
    expect(reads.run).toMatchObject({ status: 'failed' })
    expect(JSON.stringify(reads.run.error)).toContain('{{API_KEY}}')
  })

  it.each([
    { log: 'a current log', dropsProvenance: false },
    { log: 'a log from before secret provenance', dropsProvenance: true },
  ])(
    'records why in $log when the resume fails before any block runs',
    async ({ dropsProvenance }) => {
      const executionId = await pausedRun()
      if (dropsProvenance) {
        await db
          .update(workflowExecutionLogs)
          .set({ executionData: { traceSpans: [] } })
          .where(eq(workflowExecutionLogs.executionId, executionId))
      }
      const started = await PauseResumeManager.enqueueOrStartResume({
        executionId,
        workflowId,
        contextId: CONTEXT_ID,
        resumeInput: {},
        userId: ownerId,
      })
      if (started.status !== 'starting') throw new Error('Expected the resume to start')

      await expect(
        PauseResumeManager.startResumeExecution({
          ...started,
          pausedExecution: {
            ...started.pausedExecution,
            executionSnapshot: {
              snapshot: JSON.stringify({ version: SECRET, metadata: {} }),
              triggerIds: [],
            },
          },
        })
      ).rejects.toThrow(SECRET)

      const reads = await readEverywhere(executionId, started.resumeExecutionId)
      expect(reads.text).not.toContain(SECRET)
      expect(JSON.stringify(reads.run.error)).toContain(RESUME_UNRECORDED_FAILURE)
    }
  )

  it('returns a refusal Sim wrote as it is', async () => {
    const executionId = await pausedRun()
    const [row] = await db
      .select({ id: pausedExecutions.id })
      .from(pausedExecutions)
      .where(eq(pausedExecutions.executionId, executionId))
    await PauseResumeManager.setAutomaticResumeWaiting({
      pausedExecutionId: row.id,
      contextId: CONTEXT_ID,
      reason: USAGE_LIMIT,
      failure: 'usage_limited',
    })

    const reads = await readEverywhere(executionId)

    expect(reads.context.pausePoint.automaticResumeWaitingReason).toBe(USAGE_LIMIT)
    expect(reads.context.execution.metadata.automaticResumeWaiting.reason).toBe(USAGE_LIMIT)
    expect(reads.run.paused).toMatchObject({ automaticResumeWaitingReason: USAGE_LIMIT })
  })

  it.each([
    { written: 'before messages were stored', staleMessage: undefined },
    { written: 'by an old server over a newer reason', staleMessage: USAGE_LIMIT },
  ])('returns the fixed reason for text written $written', async ({ staleMessage }) => {
    const executionId = await pausedRun()
    const [row] = await db
      .select({ id: pausedExecutions.id })
      .from(pausedExecutions)
      .where(eq(pausedExecutions.executionId, executionId))
    const attemptId = generateId()
    await db.insert(resumeQueue).values({
      id: generateId(),
      pausedExecutionId: row.id,
      parentExecutionId: executionId,
      newExecutionId: attemptId,
      contextId: CONTEXT_ID,
      status: 'failed',
      failureReason: `Request to ${SECRET} failed`,
      ...(staleMessage ? { failureMessage: staleMessage } : {}),
    })
    const waiting = {
      contextId: CONTEXT_ID,
      reason: `${GAVE_UP_PREFIX}Request to ${SECRET} failed`,
      recordedAt: new Date().toISOString(),
      state: 'intervention_required',
      retryCount: 1,
    }
    await db
      .update(pausedExecutions)
      .set({
        metadata: sql`${pausedExecutions.metadata} || ${JSON.stringify({ automaticResumeWaiting: waiting })}::jsonb`,
        pausePoints: sql`jsonb_set(
          ${pausedExecutions.pausePoints},
          ARRAY[${CONTEXT_ID}],
          ${pausedExecutions.pausePoints}->(${CONTEXT_ID}::text) || ${JSON.stringify({
            automaticResumeWaitingReason: waiting.reason,
            ...(staleMessage ? { automaticResumeWaitingMessage: staleMessage } : {}),
          })}::jsonb
        )`,
      })
      .where(eq(pausedExecutions.id, row.id))

    const reads = await readEverywhere(executionId, attemptId)

    expect(reads.text).not.toContain(SECRET)
    expect(reads.context.pausePoint).toMatchObject({
      automaticResumeWaitingReason: `${GAVE_UP_PREFIX}${RESUME_FAILED_REASON}`,
      latestResumeEntry: { failureReason: RESUME_FAILED_REASON },
    })
    expect(reads.run.paused).toMatchObject({
      automaticResumeWaitingReason: `${GAVE_UP_PREFIX}${RESUME_FAILED_REASON}`,
    })
    expect(JSON.stringify(reads.attempt.error)).toContain(RESUME_FAILED_REASON)
  })
})
