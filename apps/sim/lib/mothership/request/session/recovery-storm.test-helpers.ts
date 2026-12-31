/**
 * How often reconnecting to an orphaned Chat run re-POSTs it to the worker, against real
 * Redis and PostgreSQL. The production reconnect route, stream recovery, chat lifecycle
 * and finalization run unmodified; a local HTTP server stands in for the worker. Faults
 * are injected at two seams: the leased replay append (an append that fails once or every
 * time, or a lease lost with no successor to take over) and a recovering controller's read
 * of the replay ring.
 */

import type { Server } from 'node:http'
import { db } from '@sim/db'
import {
  copilotChats,
  copilotMessages,
  copilotRuns,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, expect } from 'vitest'
import { closeRedisConnection, getRedisClient } from '@/lib/core/config/redis'
import { isTerminalStreamStatus } from '@/lib/mothership/request/session'
import { appendEvents } from '@/lib/mothership/request/session/buffer'
import { chatStreamLockKey } from '@/lib/mothership/request/session/controller-lease'
import { createEvent } from '@/lib/mothership/request/session/event'
import { GET as streamGET } from '@/app/api/mothership/chat/stream/route'

/**
 * How the stand-in worker answers a run's requests: stream `frames`, return a 500, or drop after
 * the first frame; `posts` records each request, `append` injects a fault into frame persistence,
 * and `recoveryRead` marks a pending recovery read.
 */
export interface RunFixture {
  mode: 'frames' | 'json500' | 'drop'
  frames: unknown[]
  posts: { path: string; at: number }[]
  append?: {
    frames: 'any_tool' | 'tool_result'
    effect: 'throw' | 'throw_once' | 'lose_lease'
  }
  recoveryRead: boolean
}

/** The stand-in worker each piece starts in its hoisted block. */
interface RecoveryWorker {
  runs: Map<string, RunFixture>
  /** The backoff each successful takeover persisted, in claim order, by run id. */
  claims: Map<string, { attempts: number; claimedAt: number; notBefore: number }[]>
  unexpectedRequests: { path: string; reason: string }[]
  server: Server
}

/**
 * The orphaned-run fixtures over `worker`. Registers the file-level teardown that closes the
 * worker, restores `inheritedEnv` and asserts no unexpected requests; `registerChatFixture` adds
 * the user and workspace hooks inside the suite's `describe`.
 */
export function createRecoveryHarness(
  worker: RecoveryWorker,
  inheritedEnv: Record<string, string | undefined>
) {
  const userId = generateId()
  const workspaceId = generateId()
  const chatIds: string[] = []

  /** A run whose controller died after persisting two text frames, its lock long expired. */
  async function orphanedRun(
    options: {
      status?: 'active' | 'paused_waiting_for_tool'
      recoveryBackoff?: Record<string, number>
      mode?: 'frames' | 'json500' | 'drop'
    } = {}
  ) {
    const chatId = generateId()
    chatIds.push(chatId)
    const streamId = generateId()
    const runId = generateId()
    const request = { message: 'Summarize', userId, messageId: streamId, chatId, workspaceId }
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
      status: options.status ?? 'active',
      toolExecutionVersion: 2,
      requestContext: {
        requestId: generateId(),
        controllerToken: `dead\n${generateId()}`,
        recovery: {
          kind: 'interactive_stream',
          request,
          goRoute: '/api/mothership',
          clientToolPickupExpected: false,
        },
        ...(options.recoveryBackoff ? { recoveryBackoff: options.recoveryBackoff } : {}),
      },
    })
    const fixture: RunFixture = {
      mode: options.mode ?? 'frames',
      frames: [],
      posts: [],
      recoveryRead: false,
    }
    worker.runs.set(streamId, fixture)
    await appendEvents(
      [1, 2].map((seq) =>
        createEvent({
          streamId,
          cursor: String(seq),
          seq,
          requestId: generateId(),
          type: 'text',
          payload: { channel: 'assistant', text: `part ${seq} ` },
        })
      ),
      { streamId }
    )
    const frame = (seq: number, type: string, payload: unknown) => ({
      v: 1,
      type,
      seq,
      ts: new Date().toISOString(),
      stream: { streamId, chatId },
      payload,
    })
    fixture.frames = [
      frame(1, 'tool', {
        phase: 'call',
        toolCallId: 'go-call',
        toolName: 'search_online',
        executor: 'go',
        mode: 'sync',
        arguments: { query: 'logs' },
      }),
      frame(2, 'tool', {
        phase: 'result',
        toolCallId: 'go-call',
        toolName: 'search_online',
        executor: 'go',
        mode: 'sync',
        success: true,
        output: { results: [] },
      }),
      frame(3, 'complete', { status: 'complete', textLength: 14 }),
    ]
    return { chatId, streamId, runId, fixture }
  }

  async function storedRun(runId: string) {
    const [run] = await db
      .select({
        status: copilotRuns.status,
        error: copilotRuns.error,
        requestContext: copilotRuns.requestContext,
      })
      .from(copilotRuns)
      .where(eq(copilotRuns.id, runId))
    return {
      ...run,
      recoveryBackoff: (run.requestContext as { recoveryBackoff?: Record<string, number> })
        .recoveryBackoff,
    }
  }

  /**
   * Holds `tails` browser-like reconnect tails open until the run is terminal and its chat
   * lock released, or `windowMs` passes, and returns the worker requests made meanwhile.
   */
  async function reconnect(
    { chatId, streamId, runId, fixture }: Awaited<ReturnType<typeof orphanedRun>>,
    {
      tails = 1,
      windowMs,
      waitForLeaseRelease = true,
    }: { tails?: number; windowMs: number; waitForLeaseRelease?: boolean }
  ) {
    const startedAt = Date.now()
    const controllers = Array.from({ length: tails }, () => new AbortController())
    const drains = controllers.map(async (controller) => {
      const response = await streamGET(
        new NextRequest(
          `http://localhost:3000/api/mothership/chat/stream?streamId=${streamId}&after=2`,
          { signal: controller.signal }
        ),
        { params: Promise.resolve({}) }
      )
      /** The route never observes the request signal under test, so the reader cancels. */
      await response.body
        ?.pipeTo(new WritableStream(), { signal: controller.signal })
        .catch(() => {})
    })
    while (Date.now() - startedAt < windowMs) {
      const settled =
        isTerminalStreamStatus((await storedRun(runId)).status) &&
        !(await getRedisClient().get(chatStreamLockKey(chatId)))
      if (settled) break
      await sleep(100)
    }
    for (const controller of controllers) controller.abort()
    await Promise.allSettled(drains)
    if (waitForLeaseRelease)
      for (let i = 0; i < 50 && (await getRedisClient().get(chatStreamLockKey(chatId))); i++)
        await sleep(100)
    const requests = fixture.posts.filter((post) => post.at >= startedAt)
    return {
      startedAt,
      turns: requests.filter((post) => post.path === '/api/mothership'),
      stops: requests.filter((post) => post.path === '/api/streams/explicit-abort'),
    }
  }

  afterAll(async () => {
    await new Promise<void>((resolve) => worker.server.close(() => resolve()))
    worker.runs.clear()
    worker.claims.clear()
    for (const [key, value] of Object.entries(inheritedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    expect(worker.unexpectedRequests).toEqual([])
  })

  function registerChatFixture() {
    beforeAll(async () => {
      const now = new Date()
      await db.insert(user).values({
        id: userId,
        name: 'Recovery storm fixture',
        email: `${userId}@recovery-storm.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })
      await insertWorkspaceFixture(db, {
        id: workspaceId,
        name: 'Recovery storm fixture',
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
        user: { id: userId },
        session: { id: generateId() },
      })
    })

    // eslint-disable-next-line vitest/no-duplicate-hooks -- registered by registerChatFixture inside the caller's describe, separately from the worker teardown above
    afterAll(async () => {
      for (const chatId of chatIds) {
        await db.delete(copilotMessages).where(eq(copilotMessages.chatId, chatId))
        await db.delete(copilotRuns).where(eq(copilotRuns.chatId, chatId))
        await db.delete(copilotChats).where(eq(copilotChats.id, chatId))
      }
      await db.delete(permissions).where(eq(permissions.userId, userId))
      await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
      await db.delete(user).where(eq(user.id, userId))
      await closeRedisConnection()
    })
  }

  return { orphanedRun, storedRun, reconnect, registerChatFixture }
}
