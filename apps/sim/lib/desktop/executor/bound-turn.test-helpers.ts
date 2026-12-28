/**
 * A turn bound to a desktop's background executor, against real PostgreSQL and Redis: the agent's
 * desktop calls are persisted and dispatched by the production stream handlers, the device acts
 * through the executor use cases, the user answers through the tool-permission route, Stop goes
 * through the real `requestRunStop`, and a waiter that dies is settled by the stale-execution cron.
 * Deadlines are moved on the row itself, which is all the server reads.
 */

import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  auditLog,
  copilotAsyncToolCalls,
  copilotChats,
  copilotRuns,
  desktopDevices,
  permissions,
  session,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll } from 'vitest'
import { closeRedisConnection } from '@/lib/core/config/redis'
import {
  claimDesktopTool,
  completeDesktopTool,
  listDesktopInbox,
  registerDesktopDevice,
  renewDesktopToolLease,
} from '@/lib/desktop/application/executor'
import {
  type DesktopInboxChangeReason,
  onDesktopInboxDoorbell,
} from '@/lib/desktop/executor/doorbell'
import { SIM_TOOL_EXECUTION_VERSION } from '@/lib/mothership/async-runs/lifecycle'
import { prePersistClientExecutableToolCall, sseHandlers } from '@/lib/mothership/request/handlers'
import type { StreamEvent, StreamingContext } from '@/lib/mothership/request/types'
import type { POST as authorizePOST } from '@/app/api/desktop/tool/authorize/route'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const APP_ORIGIN = 'http://localhost:3000'
const CAPABILITIES = { executor: 1, browser: true, terminal: true, localFiles: true }
/** The turn's budget for a call: far past every deadline a test exercises. */
export const TURN_WAIT_MS = 60_000
/** One durable poll of the waiter (5 s), plus slack for a loaded machine. */
export const POLL_SETTLES_MS = 8_000

/** Calls a route handler with a JSON POST to `path` on the local app origin. */
export function post(
  handler: typeof authorizePOST,
  path: string,
  body: unknown
): Promise<Response> {
  return Promise.resolve(
    handler(
      new NextRequest(new URL(path, APP_ORIGIN), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      {}
    )
  )
}

/** Polls `read` every 50 ms until `done` holds and returns that value; throws after `timeoutMs`. */
export async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 10_000
) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error('Timed out waiting for the expected state')
    await sleep(50)
  }
}

/** The stored async tool call row for `toolCallId`, or undefined when none exists. */
export async function storedCall(toolCallId: string) {
  const [row] = await db
    .select()
    .from(copilotAsyncToolCalls)
    .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
  return row
}

/** Fixture user who owns the workspace, every chat, and every desktop. */
export const userId = generateId()
/** Fixture workspace the user administers; every bound run is in it. */
export const workspaceId = generateId()
const chatIds: string[] = []
const deviceIds: string[] = []

/** A desktop signed in as the fixture user and registered as an executor. */
export async function signedInDesktop(capabilities: Record<string, unknown> = CAPABILITIES) {
  const sessionId = generateId()
  const now = new Date()
  await db.insert(session).values({
    id: sessionId,
    userId,
    token: generateId(),
    expiresAt: new Date(now.getTime() + 3_600_000),
    createdAt: now,
    updatedAt: now,
    userAgent: 'Sim Desktop',
  })
  const principal: SessionPrincipal = { kind: 'session', userId, sessionId }
  const deviceId = generateId()
  deviceIds.push(deviceId)
  await registerDesktopDevice.execute({
    principal,
    input: {
      deviceId,
      name: 'Fixture Mac',
      appVersion: '0.9.0',
      platform: 'darwin-arm64',
      capabilities: { ...CAPABILITIES, ...capabilities },
    },
  })
  const rings: DesktopInboxChangeReason[] = []
  const stopListening = onDesktopInboxDoorbell(deviceId, (reason) => rings.push(reason))
  return {
    principal,
    deviceId,
    rings,
    stopListening,
    /** The device's inbox pull, which is also what keeps it present. */
    pull: () => listDesktopInbox.execute({ principal, input: { deviceId } }),
    claim: (toolCallId: string) =>
      claimDesktopTool.execute({ principal, input: { deviceId, toolCallId } }),
    renew: (toolCallId: string, executionToken: string) =>
      renewDesktopToolLease.execute({
        principal,
        input: { deviceId, toolCallId, executionToken },
      }),
    complete: (toolCallId: string, executionToken: string, data: unknown) =>
      completeDesktopTool.execute({
        principal,
        input: { deviceId, toolCallId, executionToken, status: 'success', message: 'Done', data },
      }),
  }
}

type Desktop = Awaited<ReturnType<typeof signedInDesktop>>

/** A run admitted with its desktop calls bound to `desktop`, in a new chat or in `chatId`. */
export async function boundRun(desktop: Desktop, existingChatId?: string) {
  const chatId = existingChatId ?? generateId()
  const runId = generateId()
  const streamId = generateId()
  if (!existingChatId) {
    chatIds.push(chatId)
    await db.insert(copilotChats).values({
      id: chatId,
      userId,
      workspaceId,
      type: 'mothership',
      title: 'Bound turn',
      conversationId: streamId,
    })
  }
  await db.insert(copilotRuns).values({
    id: runId,
    executionId: generateId(),
    chatId,
    userId,
    workspaceId,
    streamId,
    toolExecutionVersion: SIM_TOOL_EXECUTION_VERSION,
    status: 'active',
    requestContext: { source: 'headless_lifecycle' },
    desktopDeviceId: desktop.deviceId,
  })
  return { chatId, runId, streamId }
}

/**
 * The agent issues a desktop call on the run: the production pre-persist and dispatch path,
 * sealed with the turn's secret registry like a live turn. `abortSignal` is the run loop's.
 */
export async function agentCalls(
  run: { runId: string; chatId: string },
  toolName: string,
  args: Record<string, unknown>,
  options: { gated?: boolean; abortSignal?: AbortSignal } = {}
) {
  const toolCallId = generateId()
  const context: StreamingContext = {
    runId: run.runId,
    chatId: run.chatId,
    messageId: generateId(),
    accumulatedContent: '',
    finalAssistantContent: '',
    answerBreaks: new Map(),
    sawMainToolCall: false,
    contentBlocks: [],
    toolCalls: new Map(),
    pendingToolPromises: new Map(),
    activeFileIntents: new Map(),
    filePreviewBudget: { contentBytes: 0 },
    seenToolCalls: new Set(),
    seenToolResults: new Set(),
    currentThinkingBlock: null,
    subagentThinkingBlocks: new Map(),
    isInThinkingBlock: false,
    subAgentContent: {},
    subAgentToolCalls: {},
    pendingContent: '',
    streamComplete: false,
    wasAborted: false,
    errors: [],
    toolPermissions: {
      enabled: options.gated === true,
      autoAllowed: new Set(),
      autoAllowPermitted: true,
    },
  }
  const event: StreamEvent = {
    type: 'tool',
    payload: {
      toolCallId,
      toolName,
      arguments: args,
      executor: 'client',
      mode: 'async',
      phase: 'call',
    },
  }
  const registry = new ResolvedSecretTraceRegistry()
  const execContext = {
    userId,
    chatId: run.chatId,
    workspaceId,
    workflowId: generateId(),
    resolvedSecretTraceRegistry: registry,
  }
  const turnOptions = {
    timeout: TURN_WAIT_MS,
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
  }
  await prePersistClientExecutableToolCall(event, context, turnOptions, execContext)
  await sseHandlers.tool(event, context, execContext, turnOptions)
  const answer = context.pendingToolPromises.get(toolCallId)
  if (!answer) throw new Error('The desktop call was not dispatched to a waiter')
  return { toolCallId, answer, context, registry }
}

/** The turn reads the call's result the way the run loop does: from its settled tool state. */
export function resultOf(context: StreamingContext, toolCallId: string) {
  return context.toolCalls.get(toolCallId)?.result
}

/** Waits until the call was offered to the device, which opens its pickup window. */
export const offered = (toolCallId: string) =>
  until(
    () => storedCall(toolCallId),
    (row) => row?.pickupDeadlineAt !== null
  )

/** Moves a deadline into the past on the database clock, as time passing would. */
export async function lapse(toolCallId: string, column: 'pickup' | 'lease', agoMs = 1_000) {
  const past = sql`clock_timestamp() - ${agoMs} * interval '1 millisecond'`
  await db
    .update(copilotAsyncToolCalls)
    .set(column === 'pickup' ? { pickupDeadlineAt: past } : { executionLeaseExpiresAt: past })
    .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
}

/** Seeds the fixture user and workspace for the enclosing suite, and removes all it made. */
export function useBoundTurnFixture() {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Bound turn fixture',
      email: `${userId}@bound-turn.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Bound turn fixture',
      ownerId: userId,
      billedAccountUserId: userId,
    })
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
    })
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: userId, email: `${userId}@bound-turn.test`, name: 'Bound turn' },
      session: { id: generateId(), userId },
    })
  })

  afterAll(async () => {
    if (chatIds.length > 0) await db.delete(copilotChats).where(inArray(copilotChats.id, chatIds))
    if (deviceIds.length > 0) {
      await db.delete(auditLog).where(inArray(auditLog.resourceId, deviceIds))
      await db.delete(desktopDevices).where(inArray(desktopDevices.id, deviceIds))
    }
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  })
}

/** Disposes the process-wide channels the turn opened and closes Redis. */
export async function releaseSharedConnections() {
  const channels = globalThis as typeof globalThis & {
    _toolConfirmationChannel?: { dispose(): void }
    _toolPermissionChannel?: { dispose(): void }
    _desktopInboxDoorbell?: { dispose(): void }
  }
  for (const name of [
    '_toolConfirmationChannel',
    '_toolPermissionChannel',
    '_desktopInboxDoorbell',
  ] as const) {
    channels[name]?.dispose()
    channels[name] = undefined
  }
  await closeRedisConnection()
}
