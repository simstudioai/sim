/**
 * Sim's own takeover of a Chat run whose controller died with no browser attached (a deploy
 * stopping the process mid-tool), against real Redis and PostgreSQL through the production
 * takeover, reconnect route and chat lifecycle. A local HTTP server stands in for the worker:
 * it answers the new controller's re-attach by re-handing the parked call, as its
 * duplicate-send path does, then answers the tool resume that follows.
 *
 * The fixture and helpers the abandoned-run takeover suites share. Each suite starts its own
 * worker server in `vi.hoisted` and hands it to {@link registerTakeoverFixture}.
 */
import { db } from '@sim/db'
import {
  copilotAsyncToolCalls,
  copilotChats,
  copilotMessages,
  copilotRuns,
  member,
  organization,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { resetEnvFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { featureFlagsMockFns } from '@sim/testing/mocks/feature-flags.mock'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { toArray, toRecord } from '@sim/utils/object'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect } from 'vitest'
import { closeRedisConnection, getRedisClient } from '@/lib/core/config/redis'
import { ABANDONED_RUN_CURSOR_KEY } from '@/lib/mothership/async-runs/orphaned-runs'
import { claimToolExecution, upsertAsyncToolCall } from '@/lib/mothership/async-runs/repository'
import { chatPubSub } from '@/lib/mothership/chat-status'
import {
  createProviderToolCallIdentity,
  scopeProviderToolCallId,
} from '@/lib/mothership/request/worker/tool-call-identity'

/** The stand-in worker a suite starts in `vi.hoisted`: what it received and what it replies. */
interface TakeoverWorker {
  requests: Array<{ path: string; body: Record<string, unknown> }>
  /** SSE frames per worker path, per stream: other suites' runs never get this worker's reply. */
  replies: Map<string, Record<string, unknown[]>>
}

/** The suite's probe on recovery's own workspace re-check, from its `vi.hoisted` mock. */
interface WorkspacePermissionProbe {
  rechecks: number
  beforeRecheck: (() => Promise<void>) | undefined
}

let worker: TakeoverWorker = { requests: [], replies: new Map() }

const ownerId = generateId()
/** The run's user: a workspace writer, not an organization member until a test adds them. */
export const userId = generateId()
/** Workspace owned by a separate owner; every fixture chat is in it. */
export const workspaceId = generateId()
/** Organization whose only member is the workspace owner. */
export const organizationId = generateId()
/**
 * Chats teardown deletes with their messages and runs; tests push any chat they create themselves.
 */
export const chatIds: string[] = []
/**
 * The Sim tool the abandoned run was executing: a read that no feature flag gates, since these
 * suites turn every flag off.
 */
export const TOOL_NAME = 'settings'
const TOOL_ARGS = { action: 'list', scope: 'workspace' }

/** Builds worker SSE frames for one stream: `(seq, type, payload) => frame`. */
export function frameFor(streamId: string, chatId: string) {
  return (seq: number, type: string, payload: unknown) => ({
    v: 1,
    type,
    seq,
    ts: new Date().toISOString(),
    stream: { streamId, chatId },
    payload,
  })
}

/**
 * A run whose controller died while its Sim tool was executing: no controller holds the
 * chat, and the tool's execution lease lapsed with no result recorded.
 */
export async function runAbandonedMidTool(
  options: {
    attempts?: number
    leaseLive?: boolean
    toolName?: string
    runId?: string
    /** Seconds left of the deadline the worker named when it first handed the call. */
    deadlineInSeconds?: number
  } = {}
) {
  const chatId = generateId()
  chatIds.push(chatId)
  const streamId = generateId()
  const runId = options.runId ?? generateId()
  const request = { message: 'Run the report', userId, messageId: streamId, chatId, workspaceId }
  await db
    .insert(copilotChats)
    .values({ id: chatId, userId, workspaceId, type: 'mothership', conversationId: streamId })
  await db.insert(copilotMessages).values({
    chatId,
    messageId: streamId,
    role: 'user',
    streamId,
    seq: 0,
    content: { id: streamId, role: 'user', content: request.message },
  })
  await db.insert(copilotRuns).values({
    id: runId,
    executionId: generateId(),
    chatId,
    userId,
    workspaceId,
    streamId,
    status: 'paused_waiting_for_tool',
    toolExecutionVersion: 2,
    requestContext: {
      requestId: generateId(),
      controllerToken: `${streamId}\n${generateId()}`,
      recovery: {
        kind: 'interactive_stream',
        request,
        goRoute: '/api/mothership',
        clientToolPickupExpected: false,
      },
    },
  })
  const toolCallId = scopeProviderToolCallId('sim-call', createProviderToolCallIdentity(runId))
  await upsertAsyncToolCall({
    runId,
    toolCallId,
    toolName: options.toolName ?? TOOL_NAME,
    args: TOOL_ARGS,
  })
  expect(
    await claimToolExecution({ toolCallId, runId, userId, ownerToken: 'dead-controller' })
  ).toMatchObject({ outcome: 'claimed' })
  await db
    .update(copilotAsyncToolCalls)
    .set({
      executionAttempts: options.attempts ?? 1,
      ...(options.deadlineInSeconds === undefined
        ? {}
        : {
            executionDeadlineAt: sql`clock_timestamp() + ${options.deadlineInSeconds} * interval '1 second'`,
          }),
      ...(options.leaseLive
        ? {}
        : { executionLeaseExpiresAt: sql`clock_timestamp() - interval '1 second'` }),
    })
    .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
  /** Its controller last wrote the run before it died, longer ago than a chat lock lives. */
  await db
    .update(copilotRuns)
    .set({ updatedAt: sql`now() - interval '2 minutes'` })
    .where(eq(copilotRuns.id, runId))

  const frame = frameFor(streamId, chatId)
  const text = 'Running the report. '
  worker.replies.set(streamId, {
    '/api/mothership': [
      frame(1, 'session', { kind: 'start' }),
      frame(2, 'text', { channel: 'assistant', text, textOffset: 0 }),
      frame(3, 'tool', {
        phase: 'call',
        toolCallId: 'sim-call',
        toolName: TOOL_NAME,
        executor: 'sim',
        mode: 'async',
        arguments: TOOL_ARGS,
        ...(options.deadlineInSeconds === undefined ? {} : { deadlineMs: 900_000 }),
      }),
      frame(4, 'run', {
        kind: 'checkpoint_pause',
        checkpointId: generateId(),
        executionId: generateId(),
        runId: generateId(),
        pendingToolCallIds: ['sim-call'],
      }),
    ],
    '/api/tools/resume': [
      frame(5, 'text', { channel: 'assistant', text: 'done', textOffset: text.length }),
      frame(6, 'complete', { status: 'complete', textLength: text.length + 4 }),
    ],
  })
  return { chatId, streamId, runId, toolCallId }
}

/** The run's status, error, and request context, or undefined when the row is gone. */
export async function storedRun(runId: string) {
  const [run] = await db
    .select({
      status: copilotRuns.status,
      error: copilotRuns.error,
      requestContext: copilotRuns.requestContext,
    })
    .from(copilotRuns)
    .where(eq(copilotRuns.id, runId))
  return run
}

/** The tool call's status, attempts, owner token, error, and deadline. */
export async function storedTool(toolCallId: string) {
  const [tool] = await db
    .select({
      status: copilotAsyncToolCalls.status,
      attempts: copilotAsyncToolCalls.executionAttempts,
      ownerToken: copilotAsyncToolCalls.executionOwnerToken,
      error: copilotAsyncToolCalls.error,
      deadlineAt: copilotAsyncToolCalls.executionDeadlineAt,
    })
    .from(copilotAsyncToolCalls)
    .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
  return tool
}

/**
 * Polls the run every 100 ms for up to 20 s; returns its terminal status, or the last status seen.
 */
export async function waitForTerminal(runId: string) {
  let status: string | undefined
  for (let attempt = 0; attempt < 200; attempt++) {
    status = (await storedRun(runId))?.status
    if (status === 'complete' || status === 'error' || status === 'cancelled') return status
    await sleep(100)
  }
  return status
}

/** Worker requests to `path` for the stream, matched by `messageId` or `streamId`. */
export function requestsFor(streamId: string, path: string) {
  return worker.requests.filter(
    (request) =>
      request.path === path && (request.body.messageId ?? request.body.streamId) === streamId
  )
}

/**
 * Asserts the stream got exactly one tool resume carrying exactly the `sim-call` result, and
 * returns that result.
 */
export function resumedResult(streamId: string) {
  const resumes = requestsFor(streamId, '/api/tools/resume')
  expect(resumes).toHaveLength(1)
  const results = toArray(resumes[0].body.results).map((result) => toRecord(result))
  expect(results).toHaveLength(1)
  expect(results[0].callId).toBe('sim-call')
  return results[0]
}

/** Asserts the stream's single resumed `sim-call` result reports success. */
export function expectResumedSuccess(streamId: string) {
  const result = resumedResult(streamId)
  expect(result.success, JSON.stringify(result.data)).toBe(true)
}

/**
 * Registers the suite's fixture hooks (users, workspace, organization, per-test reset, cleanup)
 * in the enclosing `describe`, and binds the helpers to the suite's worker.
 */
export function registerTakeoverFixture(bound: {
  worker: TakeoverWorker
  workspacePermission: WorkspacePermissionProbe
}) {
  worker = bound.worker
  beforeAll(async () => {
    const now = new Date()
    for (const id of [ownerId, userId]) {
      await db.insert(user).values({
        id,
        name: 'Run takeover fixture',
        email: `${id}@run-takeover.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })
    }
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Run takeover fixture',
      ownerId,
      billedAccountUserId: ownerId,
    })
    await db
      .insert(organization)
      .values({ id: organizationId, name: 'Run takeover fixture', slug: organizationId })
    await db
      .insert(member)
      .values({ id: generateId(), organizationId, userId: ownerId, role: 'owner' })
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: userId },
      session: { id: generateId() },
    })
  })

  beforeEach(async () => {
    worker.requests.length = 0
    resetEnvFlagsMock()
    featureFlagsMockFns.mockIsFeatureEnabled.mockResolvedValue(false)
    bound.workspacePermission.rechecks = 0
    bound.workspacePermission.beforeRecheck = undefined
    await getRedisClient().del(ABANDONED_RUN_CURSOR_KEY)
    await db
      .insert(permissions)
      .values({
        id: generateId(),
        userId,
        entityType: 'workspace',
        entityId: workspaceId,
        permissionType: 'write',
      })
      .onConflictDoNothing()
  })

  afterAll(async () => {
    for (const chatId of chatIds) {
      await db.delete(copilotMessages).where(eq(copilotMessages.chatId, chatId))
      await db.delete(copilotRuns).where(eq(copilotRuns.chatId, chatId))
      await db.delete(copilotChats).where(eq(copilotChats.id, chatId))
    }
    await db.delete(permissions).where(eq(permissions.entityId, workspaceId))
    await db.delete(member).where(eq(member.organizationId, organizationId))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    for (const id of [ownerId, userId]) await db.delete(user).where(eq(user.id, id))
    chatPubSub.dispose()
    await closeRedisConnection()
  })
}
