/**
 * Shared fixtures for the replay-budget integration pieces: the leased Chat stream writer and its
 * replay-budget failure path against real Redis and PostgreSQL. Each piece's local HTTP server
 * stands in for the worker's abort endpoint, and a scripted lifecycle stands in for the worker's
 * event stream; everything between them — the writer, the Redis append script, the chat lock,
 * run finalization, the reconnect route, and stream recovery — is production code.
 */
import { trace } from '@opentelemetry/api'
import { TracerProvider } from '@opentelemetry/sdk-trace'
import { db } from '@sim/db'
import { copilotChats, copilotRuns, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect } from 'vitest'
import { getRedisClient } from '@/lib/core/config/redis'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import { createSSEStream } from '@/lib/mothership/request/lifecycle/start'
import { acquirePendingChatStream } from '@/lib/mothership/request/session/abort'
import { chatStreamLockKey } from '@/lib/mothership/request/session/controller-lease'
import type { StreamEvent } from '@/lib/mothership/request/session/types'

/** One mebibyte in bytes. */
export const MB = 1024 * 1024

/** The raw members of the stream's Redis event ring, oldest first. */
export async function storedMembers(streamId: string): Promise<string[]> {
  return getRedisClient().zrange(`mothership_stream:${streamId}:events`, 0, -1)
}

/** A worker `tool` call event for an async call run by `executor` (Sim by default). */
export function toolCall(
  toolCallId: string,
  toolName: string,
  args: Record<string, unknown>,
  executor: 'sim' | 'go' | 'client' = 'sim'
): StreamEvent {
  return {
    type: 'tool',
    payload: { toolCallId, toolName, executor, mode: 'async', phase: 'call', arguments: args },
  }
}

/** Parses the JSON payload of every `data:` frame in an SSE body. */
export function dataFrames(body: string) {
  return body
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)))
}

/** An assistant `text` event carrying `value`. */
export function text(value: string): StreamEvent {
  return { type: 'text', payload: { channel: 'assistant', text: value } }
}

/** The scripted worker state a turn resets and reads; each piece owns its own instance. */
interface ScriptedWorker {
  script: unknown[]
  runs: unknown[]
  abortRequests: unknown[]
}

/**
 * Registers the fixture user, workspace and chat for a turn whose stream exhausts its replay
 * budget, and returns them with `runTurn`, which admits a turn the way the chat POST does, runs
 * its controller, and returns its frames.
 */
export function useReplayBudgetTurnFixture(worker: ScriptedWorker) {
  const userId = generateId()
  const workspaceId = generateId()
  const chatId = generateId()

  /** Resolves when a controller's root span ends, the last step of its teardown. */
  const teardowns = new Map<string, () => void>()

  beforeAll(async () => {
    trace.disable()
    trace.setGlobalTracerProvider(
      new TracerProvider({
        spanProcessors: [
          {
            onStart: () => {},
            onEnd: (span) => {
              const streamId = span.attributes[TraceAttr.StreamId]
              if (span.name === TraceSpan.GenAiAgentExecute && typeof streamId === 'string') {
                teardowns.get(streamId)?.()
              }
            },
            forceFlush: async () => {},
            shutdown: async () => {},
          },
        ],
      })
    )
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Replay budget fixture',
      email: `${userId}@replay-budget.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Replay budget fixture',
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
    await db.insert(copilotChats).values({ id: chatId, userId, workspaceId, type: 'mothership' })
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: userId },
      session: { id: generateId() },
    })
  })

  afterAll(async () => {
    await db.delete(copilotChats).where(eq(copilotChats.id, chatId))
    await db.delete(permissions).where(eq(permissions.userId, userId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
    trace.disable()
  })

  async function runTurn(script: unknown[], prepare?: (streamId: string) => Promise<void>) {
    const streamId = generateId()
    const teardown = new Promise<void>((resolve) => teardowns.set(streamId, resolve))
    const runId = generateId()
    expect(await acquirePendingChatStream(chatId, streamId, 0)).toBe(true)
    const controllerToken = await getRedisClient().get(chatStreamLockKey(chatId))
    if (!controllerToken) throw new Error('The turn holds no chat lock')
    const request = {
      message: 'Summarize the logs',
      userId,
      messageId: streamId,
      chatId,
      workspaceId,
    }
    const [run] = await db
      .insert(copilotRuns)
      .values({
        id: runId,
        executionId: generateId(),
        chatId,
        userId,
        workspaceId,
        streamId,
        requestContext: {
          requestId: generateId(),
          controllerToken,
          recovery: {
            kind: 'interactive_stream',
            request,
            goRoute: '/api/mothership',
            clientToolPickupExpected: false,
          },
        },
      })
      .returning()
    await prepare?.(streamId)
    worker.runs.length = 0
    worker.abortRequests.length = 0
    worker.script = script
    const response = createSSEStream({
      requestPayload: request,
      userId,
      streamId,
      executionId: run.executionId,
      runId,
      chatId,
      currentChat: { title: 'Existing title' },
      message: request.message,
      titleModel: '',
      requestId: generateId(),
      workspaceId,
      admittedRun: run,
      orchestrateOptions: { userId, workspaceId, chatId, runId, interactive: true },
    })
    /** A controller whose teardown throws errors its client stream; its frames are then moot. */
    const frames = dataFrames(await new Response(response).text().catch(() => ''))
    await teardown
    return { streamId, runId, frames }
  }

  return { userId, workspaceId, chatId, runTurn }
}
