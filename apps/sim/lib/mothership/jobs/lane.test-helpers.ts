/**
 * The schedule tick's job lane against real PostgreSQL and Redis: claiming occurrences, starting
 * each as a durable unattended turn in its job's chat through the production admission and chat
 * lifecycle, reconciling lost dispatches, surviving the death of the Sim process driving a turn,
 * and finalizing each occurrence once. A local HTTP server stands in for the worker; each POST
 * for a turn is one leg, which ends the turn, fails it, or stays open until the test acts.
 */

import { db } from '@sim/db'
import {
  copilotChats,
  copilotMessages,
  copilotRuns,
  jobExecutionLogs,
  permissions,
  user,
  workflowSchedule,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { resetEnvFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { featureFlagsMockFns } from '@sim/testing/mocks/feature-flags.mock'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach } from 'vitest'
import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { closeRedisConnection } from '@/lib/core/config/redis'
import { chatPubSub } from '@/lib/mothership/chat-status'
import { jobOccurrenceId } from '@/lib/mothership/jobs/occurrence'
import { reconcileJobRuns } from '@/lib/mothership/jobs/reconcile'
import { getLocalChatStreamLease } from '@/lib/mothership/request/session/abort'

/** The requests the stand-in worker received, which each piece's worker records. */
interface WorkerRequests {
  requests: Array<{ path: string; body: Record<string, unknown> }>
}

let workerRequests: WorkerRequests['requests'] = []

/** Fixture user who owns the workspace and every job. */
export const userId = generateId()
/** Fixture workspace every job and chat belongs to. */
export const workspaceId = generateId()

/** The fixture user's billing attribution, which the caller of an unattended turn resolves. */
export const payer = () => resolveBillingAttribution({ actorUserId: userId, workspaceId })
const chatIds: string[] = []
const scheduleIds: string[] = []

/** Polls `condition` every 50 ms; throws naming `what` after `timeoutMs`. */
export async function waitFor(condition: () => Promise<boolean>, what: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await condition()) return
    await sleep(50)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

interface JobFixture {
  cronExpression?: string | null
  dueAt?: Date
  maxRuns?: number | null
  runCount?: number
  lifecycle?: 'persistent' | 'until_complete'
}

/**
 * Inserts a job schedule with its own chat, due one second ago unless `dueAt` is given; returns its
 * ids and occurrence id.
 */
export async function seedJob(options: JobFixture = {}) {
  const chatId = generateId()
  chatIds.push(chatId)
  await db
    .insert(copilotChats)
    .values({ id: chatId, userId, workspaceId, type: 'mothership', title: 'Job chat' })
  const scheduleId = generateId()
  scheduleIds.push(scheduleId)
  const dueAt = options.dueAt ?? new Date(Date.now() - 1_000)
  await db.insert(workflowSchedule).values({
    id: scheduleId,
    triggerType: 'schedule',
    sourceType: 'job',
    jobTitle: 'Nightly triage',
    prompt: 'Triage the overnight queue.',
    successCondition: 'The queue is empty.',
    lifecycle: options.lifecycle ?? 'persistent',
    cronExpression: options.cronExpression === undefined ? '0 * * * *' : options.cronExpression,
    nextRunAt: dueAt,
    maxRuns: options.maxRuns ?? null,
    runCount: options.runCount ?? 0,
    sourceUserId: userId,
    sourceWorkspaceId: workspaceId,
    sourceChatId: chatId,
    secretScope: 'selected',
    mountedSecrets: [],
  })
  return { chatId, scheduleId, occurrenceId: jobOccurrenceId(scheduleId, dueAt), dueAt }
}

/** The schedule's status, next run, run and failure counts, and disabled reason. */
export async function schedule(scheduleId: string) {
  const [row] = await db
    .select({
      status: workflowSchedule.status,
      nextRunAt: workflowSchedule.nextRunAt,
      runCount: workflowSchedule.runCount,
      failedCount: workflowSchedule.failedCount,
      disabledReason: workflowSchedule.disabledReason,
    })
    .from(workflowSchedule)
    .where(eq(workflowSchedule.id, scheduleId))
  return row
}

/**
 * The job execution log rows for a schedule, with the dispatch failure count read from execution
 * data.
 */
export async function runsOf(scheduleId: string) {
  return db
    .select({
      executionId: jobExecutionLogs.executionId,
      status: jobExecutionLogs.status,
      outcome: jobExecutionLogs.outcome,
      summary: jobExecutionLogs.summary,
      dispatchFailures: sql<
        number | null
      >`(${jobExecutionLogs.executionData}->>'dispatchFailures')::int`,
    })
    .from(jobExecutionLogs)
    .where(eq(jobExecutionLogs.scheduleId, scheduleId))
}

/** The usage gate's answer when the payer's usage can't be read. */
export const usageOutage = {
  isExceeded: true,
  message: 'Usage could not be checked.',
  reason: 'usage_unavailable' as const,
}

/** Makes a schedule due again now, as its next occurrence arriving would. */
export async function dueAgain(scheduleId: string) {
  const dueAt = new Date(Date.now() - 1_000)
  await db
    .update(workflowSchedule)
    .set({ nextRunAt: dueAt })
    .where(eq(workflowSchedule.id, scheduleId))
  return jobOccurrenceId(scheduleId, dueAt)
}

/** The worker requests that were legs of the turn streaming to `streamId`. */
export function legsFor(streamId: string) {
  return workerRequests.filter(
    (request) => request.path === '/api/mothership' && request.body.messageId === streamId
  )
}

/** Reconciler passes (as successive ticks run them) until the occurrence's record is closed. */
export async function reconcileUntilSettled(executionId: string) {
  await waitFor(async () => {
    await reconcileJobRuns(new Date())
    const [row] = await db
      .select({ status: jobExecutionLogs.status })
      .from(jobExecutionLogs)
      .where(eq(jobExecutionLogs.executionId, executionId))
    return row?.status === 'complete' || row?.status === 'error'
  }, 'the occurrence to settle')
}

/**
 * Waits for the turn streaming to `streamId` to let go of its chat. Its controller releases the
 * chat only in teardown, after the occurrence settles, so the next occurrence dispatched into the
 * same chat waits for this or finds it busy.
 */
export async function waitForChatRelease(chatId: string, streamId: string) {
  await waitFor(
    async () => !getLocalChatStreamLease(chatId, streamId),
    'the turn to release its chat'
  )
}

/** Registers the fixture user, workspace, and per-test reset against the piece's worker. */
export function registerJobLaneHooks(worker: WorkerRequests) {
  workerRequests = worker.requests
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Job lane fixture',
      email: `${userId}@job-lane.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Job lane fixture',
      ownerId: userId,
      billedAccountUserId: userId,
    })
  })

  beforeEach(async () => {
    worker.requests.length = 0
    resetEnvFlagsMock()
    featureFlagsMockFns.mockIsFeatureEnabled.mockResolvedValue(false)
    await db
      .insert(permissions)
      .values({
        id: generateId(),
        userId,
        entityType: 'workspace',
        entityId: workspaceId,
        permissionType: 'admin',
      })
      .onConflictDoNothing()
    /** Each test sees only its own jobs as due. */
    await db
      .update(workflowSchedule)
      .set({ status: 'disabled' })
      .where(eq(workflowSchedule.sourceWorkspaceId, workspaceId))
  })

  afterAll(async () => {
    for (const scheduleId of scheduleIds) {
      await db.delete(jobExecutionLogs).where(eq(jobExecutionLogs.scheduleId, scheduleId))
      await db.delete(workflowSchedule).where(eq(workflowSchedule.id, scheduleId))
    }
    for (const chatId of chatIds) {
      await db.delete(copilotMessages).where(eq(copilotMessages.chatId, chatId))
      await db.delete(copilotRuns).where(eq(copilotRuns.chatId, chatId))
      await db.delete(copilotChats).where(eq(copilotChats.id, chatId))
    }
    await db.delete(permissions).where(eq(permissions.userId, userId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
    chatPubSub.dispose()
    await closeRedisConnection()
  })
}
