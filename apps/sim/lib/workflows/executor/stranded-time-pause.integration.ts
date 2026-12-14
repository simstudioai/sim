/**
 * A timed wait that comes due while it cannot be admitted, against real PostgreSQL: a usage limit
 * or a short outage keeps the wait scheduled for the poller instead of stranding it, a refusal
 * that will not clear strands it once and tells the workspace once, a person's refused resume is never
 * queued twice, and a person can resume a due wait by hand but never skip one that is not due.
 */
import { db } from '@sim/db'
import { pausedExecutions, resumeQueue, user, workflow, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'
import type { AutomaticResumeFailureKind } from '@/lib/workflows/executor/resume-policy'
import { emitRunStrandedEvent } from '@/lib/workspace-events/emitter'
import type { ExecutionResumer } from '@/executor/types'

vi.mock('@/lib/workspace-events/emitter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/workspace-events/emitter')>()),
  emitRunStrandedEvent: vi.fn(),
}))

const ownerId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const HOUR_MS = 60 * 60 * 1000

async function pausedWait(resumeAt: Date, retryCount = 0, pauseKind: 'time' | 'human' = 'time') {
  const id = generateId()
  const executionId = generateId()
  await db.insert(pausedExecutions).values({
    id,
    workflowId,
    executionId,
    executionSnapshot: {},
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

function refuse(pause: PausedFixture, resumeEntryId: string, failure: AutomaticResumeFailureKind) {
  return PauseResumeManager.markResumeAttemptFailed({
    resumeEntryId,
    pausedExecutionId: pause.id,
    parentExecutionId: pause.executionId,
    contextId: 'wait',
    failureReason: 'Resume refused',
    preserveForRetry: true,
    failure,
  })
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Stranded wait fixture',
    email: `${ownerId}@stranded-wait.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Stranded wait fixture',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'Stranded wait fixture',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
})

afterAll(async () => {
  await db.delete(pausedExecutions).where(eq(pausedExecutions.workflowId, workflowId))
  await db.delete(workflow).where(eq(workflow.id, workflowId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, ownerId))
})

beforeEach(() => {
  vi.mocked(emitRunStrandedEvent).mockClear()
})

describe('a due timed wait that is not admitted', () => {
  it('stays scheduled while the workspace is over its usage limit', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))
    const before = Date.now()

    await PauseResumeManager.setAutomaticResumeWaiting({
      pausedExecutionId: wait.id,
      contextId: 'wait',
      reason: 'Usage limit exceeded',
      failure: 'usage_limited',
    })

    const row = await readRow(wait.id)
    const retryAt = row.nextResumeAt?.getTime() ?? 0
    expect(retryAt).toBeGreaterThan(before)
    expect(retryAt).toBeLessThanOrEqual(before + HOUR_MS)
    expect(row.automaticResumeRetryCount).toBe(1)
    expect(row.metadata).toMatchObject({ automaticResumeWaiting: { state: 'waiting' } })
    expect(emitRunStrandedEvent).not.toHaveBeenCalled()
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
    expect(emitRunStrandedEvent).toHaveBeenCalledOnce()
    expect(emitRunStrandedEvent).toHaveBeenCalledWith({
      workflowId,
      executionId: wait.executionId,
      reason: expect.stringContaining('Account suspended'),
    })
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
    expect(emitRunStrandedEvent).not.toHaveBeenCalled()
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

  it('refuses a person over the usage limit to their face, without queueing or an event', async () => {
    const pause = await pausedWait(new Date(Date.now() - 1000), 0, 'human')
    const entryId = await claim(pause, { subjectUserId: ownerId })

    await refuse(pause, entryId, 'usage_limited')

    expect((await readRow(pause.id)).nextResumeAt).toBeNull()
    expect(await resumeStatusOf(pause.id)).toBe('paused')
    expect(emitRunStrandedEvent).not.toHaveBeenCalled()
  })

  it("holds a person's resume through an outage as one entry, and reports it if that gives up", async () => {
    const pause = await pausedWait(new Date(Date.now() - 1000), 0, 'human')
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
    expect(emitRunStrandedEvent).toHaveBeenCalledOnce()
  })
})

describe('resuming a stranded timed wait by hand', () => {
  it('admits a due wait on the human resume path, with no input', async () => {
    const wait = await pausedWait(new Date(Date.now() - 1000))
    await PauseResumeManager.setAutomaticResumeWaiting({
      pausedExecutionId: wait.id,
      contextId: 'wait',
      reason: 'Account suspended',
      failure: 'permanent',
    })

    const result = await PauseResumeManager.enqueueOrStartResume({
      executionId: wait.executionId,
      workflowId,
      contextId: 'wait',
      resumeInput: { injected: true },
      userId: ownerId,
      resumedBy: { subjectUserId: ownerId },
      allowedPauseKinds: ['human'],
      allowDueTimePause: true,
    })

    expect(result.status).toBe('starting')
    const [entry] = await db
      .select({ resumeInput: resumeQueue.resumeInput })
      .from(resumeQueue)
      .where(eq(resumeQueue.pausedExecutionId, wait.id))
    expect(entry.resumeInput).toEqual({})
    expect(await resumeStatusOf(wait.id)).toBe('resuming')
  })

  it('refuses a wait that is not due yet', async () => {
    const wait = await pausedWait(new Date(Date.now() + HOUR_MS))

    await expect(
      PauseResumeManager.enqueueOrStartResume({
        executionId: wait.executionId,
        workflowId,
        contextId: 'wait',
        resumeInput: {},
        userId: ownerId,
        resumedBy: { subjectUserId: ownerId },
        allowedPauseKinds: ['human'],
        allowDueTimePause: true,
      })
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(await resumeStatusOf(wait.id)).toBe('paused')
  })
})
