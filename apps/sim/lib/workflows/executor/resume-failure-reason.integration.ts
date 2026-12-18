/**
 * What readers of a run see after it failed in the background or a resume of it failed, against
 * real PostgreSQL and through the real routes: a reason Sim wrote as it is, and a fixed message in
 * place of any other error, whose text can repeat a value the run resolved. The error itself is in
 * the run log, redacted, and the job names the execution that log is under.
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
import { RESUME_FAILED_REASON, RUN_FAILED_REASON } from '@/lib/core/async-jobs/readable-error'
import { buildRecordedJobFailureResult } from '@/lib/core/async-jobs/recorded-failure'
import { type JobType, STALE_PENDING_JOB_ERROR } from '@/lib/core/async-jobs/types'
import { getTimeoutErrorMessage } from '@/lib/core/execution-limits'
import { encryptSecret } from '@/lib/core/security/encryption'
import { executeWorkflowOperation } from '@/lib/workflows/application/execute-workflow'
import { readWorkflowRun } from '@/lib/workflows/application/read-workflow-run'
import { WORKFLOW_EXECUTION_JOB_ID_PREFIX } from '@/lib/workflows/executor/execution-job-ids'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'
import { RESUME_UNRECORDED_FAILURE } from '@/lib/workflows/executor/resume-policy'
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
/** Deployed without a pause, so a run of it fails at its request. */
const requestWorkflowId = generateId()
const SECRET = `resolved-secret-${generateId()}`
const CONTEXT_ID = 'approval'
/** The start of the reason the API documents for a wait Sim gave up on. */
const GAVE_UP_PREFIX = 'Automatic resume requires manual intervention: '
const USAGE_LIMIT =
  'Usage limit exceeded: $12.00 of $10.00 used. Please upgrade your plan to continue.'
const NOT_DEPLOYED = 'Workflow is not deployed'
const TIMED_OUT = getTimeoutErrorMessage(5 * 60_000)
/** Background job rows the tests wrote, removed after the file. */
const jobIds: string[] = []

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

/** The request fails on its first try, and its error repeats the address. */
const request = block('request', 'api', { url: 'ftp://{{API_KEY}}', method: 'GET' })

/** The block after the approval is the failing request. */
const deployedState = {
  blocks: {
    start: block('start', 'start_trigger', {}),
    [CONTEXT_ID]: block(CONTEXT_ID, 'human_in_the_loop', {}),
    request,
  },
  edges: [
    { id: 'start-approval', source: 'start', target: CONTEXT_ID },
    { id: 'approval-request', source: CONTEXT_ID, target: 'request' },
  ],
  loops: {},
  parallels: {},
  variables: {},
}

const requestState = {
  blocks: { start: block('start', 'start_trigger', {}), request },
  edges: [{ id: 'start-request', source: 'start', target: 'request' }],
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
  await db.insert(workflow).values(
    [workflowId, requestWorkflowId].map((id) => ({
      id,
      userId: ownerId,
      workspaceId,
      name: `Resume reason fixture ${id}`,
      isDeployed: true,
      deployedAt: now,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(workflowDeploymentVersion).values([
    { id: generateId(), workflowId, version: 1, state: deployedState, isActive: true },
    {
      id: generateId(),
      workflowId: requestWorkflowId,
      version: 1,
      state: requestState,
      isActive: true,
    },
  ])
})

afterAll(async () => {
  const workflowIds = [workflowId, requestWorkflowId]
  if (jobIds.length > 0) await db.delete(asyncJobs).where(inArray(asyncJobs.id, jobIds))
  await db.delete(pausedExecutions).where(eq(pausedExecutions.workflowId, workflowId))
  await db
    .delete(workflowExecutionLogs)
    .where(inArray(workflowExecutionLogs.workflowId, workflowIds))
  await db
    .delete(workflowExecutionSnapshots)
    .where(inArray(workflowExecutionSnapshots.workflowId, workflowIds))
  await db.delete(permissions).where(eq(permissions.entityId, workspaceId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, [ownerId, readerId]))
})

/** Reads a background job over the status route, as a member who can only read the workspace. */
async function readJob(jobId: string) {
  signInAs(readerId)
  const response = await getJobStatus(
    createMockRequest({ url: `/api/jobs/${jobId}` }),
    createRouteContext({ jobId })
  )
  expect(response.status).toBe(200)
  return response.json()
}

const THROWN = `Request to ${SECRET} failed`

interface StoredJobCase {
  job: string
  type: JobType
  status: 'completed' | 'failed' | 'cancelled'
  error?: string | null
  output?: unknown
  returned: string
}

describe('reads of a background job whose run failed', () => {
  it.each<StoredJobCase>([
    {
      job: 'a run that threw',
      type: 'workflow-execution',
      status: 'failed',
      error: THROWN,
      returned: RUN_FAILED_REASON,
    },
    {
      job: 'a run that recorded its failure',
      type: 'workflow-execution',
      status: 'completed',
      output: buildRecordedJobFailureResult({ workflowId, executionId: 'run', error: THROWN }),
      returned: RUN_FAILED_REASON,
    },
    {
      job: 'a refusal Sim wrote',
      type: 'workflow-execution',
      status: 'completed',
      output: buildRecordedJobFailureResult({
        workflowId,
        executionId: 'run',
        error: NOT_DEPLOYED,
        writtenBySim: true,
      }),
      returned: NOT_DEPLOYED,
    },
    {
      job: 'a recorded failure whose text is a timeout message',
      type: 'workflow-execution',
      status: 'completed',
      output: buildRecordedJobFailureResult({ workflowId, executionId: 'run', error: TIMED_OUT }),
      returned: RUN_FAILED_REASON,
    },
    {
      job: 'a timeout',
      type: 'workflow-execution',
      status: 'failed',
      error: TIMED_OUT,
      returned: TIMED_OUT,
    },
    {
      job: 'a timeout message that goes on',
      type: 'workflow-execution',
      status: 'failed',
      error: `${TIMED_OUT}: ${THROWN}`,
      returned: RUN_FAILED_REASON,
    },
    {
      job: 'a run abandoned before it started',
      type: 'workflow-execution',
      status: 'failed',
      error: STALE_PENDING_JOB_ERROR,
      returned: STALE_PENDING_JOB_ERROR,
    },
    {
      job: 'a cancelled run',
      type: 'workflow-execution',
      status: 'cancelled',
      error: 'Cancelled',
      returned: 'Cancelled',
    },
    {
      job: 'a webhook run that threw',
      type: 'webhook-execution',
      status: 'failed',
      error: THROWN,
      returned: RUN_FAILED_REASON,
    },
    {
      job: 'a resume that threw',
      type: 'resume-execution',
      status: 'failed',
      error: THROWN,
      returned: RESUME_FAILED_REASON,
    },
    {
      job: 'a resume that failed with no error',
      type: 'resume-execution',
      status: 'failed',
      error: null,
      returned: RESUME_FAILED_REASON,
    },
    {
      job: 'a cancelled resume',
      type: 'resume-execution',
      status: 'cancelled',
      error: 'Cancelled',
      returned: 'Cancelled',
    },
  ])(
    'returns $returned for $job',
    async ({ type, status, error = null, output = null, returned }) => {
      const executionId = generateId()
      /** The id a queued run's job has, which a run read looks up before the run has a log. */
      const jobId =
        type === 'workflow-execution'
          ? `${WORKFLOW_EXECUTION_JOB_ID_PREFIX}${executionId}`
          : generateId()
      jobIds.push(jobId)
      await db.insert(asyncJobs).values({
        id: jobId,
        type,
        payload: {},
        status,
        error,
        output,
        metadata: {
          workflowId,
          workspaceId,
          userId: ownerId,
          correlation: { executionId, requestId: 'request', source: 'workflow', workflowId },
        },
      })
      const readStatus = status === 'cancelled' ? 'cancelled' : 'failed'

      const job = await readJob(jobId)

      expect(job).toMatchObject({ status: readStatus, error: returned, executionId })
      expect(JSON.stringify(job)).not.toContain(SECRET)
      if (type !== 'workflow-execution') return
      /** A run with no log yet reads from its job, so the run read must hold back the same text. */
      const run = await readWorkflowRun.execute({
        principal: createSessionPrincipal({ userId: readerId, sessionId: generateId() }),
        input: { workflowId, runId: executionId, includeOutput: true, selectedOutputs: [] },
      })
      expect(run).toMatchObject({
        status: readStatus,
        error: readStatus === 'failed' ? returned : null,
      })
      expect(JSON.stringify(run)).not.toContain(SECRET)
    }
  )

  it('returns a fixed error and the execution for a run whose error repeats a secret', async () => {
    const result = await executeWorkflowOperation.execute({
      principal: createSessionPrincipal({ userId: ownerId, sessionId: generateId() }),
      input: {
        workflowId: requestWorkflowId,
        requestId: generateId(),
        input: {},
        mode: 'async',
        requestHeaders: new Headers(),
      },
    })
    if (!result.ok || !('queued' in result)) throw new Error('Expected a queued run')
    const { jobId, executionId } = result
    jobIds.push(jobId)
    const settled = await vi.waitFor(
      async () => {
        const [row] = await db.select().from(asyncJobs).where(eq(asyncJobs.id, jobId))
        expect(['completed', 'failed']).toContain(row?.status)
        return row
      },
      { timeout: 20_000, interval: 250 }
    )
    /**
     * The run recorded its failure, and the job stored the error as the run threw it. This proves
     * the read below has a secret to hold back; a fix that redacts the stored error changes it.
     */
    expect(settled?.status).toBe('completed')
    expect(JSON.stringify(settled?.output)).toContain(SECRET)

    const job = await readJob(jobId)

    expect(job).toMatchObject({ status: 'failed', error: RUN_FAILED_REASON, executionId })
    expect(JSON.stringify(job)).not.toContain(SECRET)
  })
})

describe('reads of a run whose resume failed', () => {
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
