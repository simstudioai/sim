/**
 * Reconnects that Sim's replay ring can no longer serve, against real Redis and
 * PostgreSQL through the production reconnect route. A local HTTP server stands in for
 * the worker's read-only replay endpoint; everything on Sim's side is production code.
 */

import type { Server } from 'node:http'
import { db } from '@sim/db'
import { copilotChats, copilotRuns, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach } from 'vitest'
import { closeRedisConnection } from '@/lib/core/config/redis'
import { allocateCursor, appendEvents } from '@/lib/mothership/request/session/buffer'
import { createEvent } from '@/lib/mothership/request/session/event'
import { GET as streamGET } from '@/app/api/mothership/chat/stream/route'

/** The stand-in replay endpoint each piece starts in its hoisted block. */
interface ReplayWorker {
  requests: Array<Record<string, unknown>>
  /** What the replay endpoint answers: an HTTP status, or SSE frames. */
  reply: { status: number; frames: unknown[] }
  server: Server
}

/** Fixture user who owns the workspace and chat and is the signed-in session. */
export const userId = generateId()
/** Fixture workspace the user administers. */
export const workspaceId = generateId()
/** Chat every fixture run is in; teardown deletes its runs. */
export const chatId = generateId()

/** Parses the JSON payload of every `data:` frame in an SSE body. */
export function dataFrames(body: string) {
  return body
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)))
}

/** A worker frame as the replay endpoint writes it, with the worker's own sequence. */
export function workerFrame(streamId: string, seq: number, type: string, payload: unknown) {
  return {
    v: 1,
    type,
    seq,
    ts: new Date().toISOString(),
    stream: { streamId, chatId },
    payload,
  }
}

/** Appends one assistant text event to the stream's Redis ring at the next cursor. */
export async function appendText(streamId: string, value: string): Promise<void> {
  const { seq, cursor } = await allocateCursor(streamId)
  await appendEvents([
    createEvent({
      streamId,
      cursor,
      seq,
      requestId: 'req-ring',
      type: 'text',
      payload: { channel: 'assistant', text: value },
    }),
  ])
}

/** A live run whose ring holds only the last five of its ten events. */
export async function liveRunWithTrimmedRing(): Promise<{ streamId: string; runId: string }> {
  const streamId = generateId()
  const runId = generateId()
  await db.insert(copilotRuns).values({
    id: runId,
    executionId: generateId(),
    chatId,
    userId,
    workspaceId,
    streamId,
  })
  for (let index = 1; index <= 10; index++) await appendText(streamId, `part ${index} `)
  return { streamId, runId }
}

/**
 * Calls the reconnect route for `streamId` after cursor `after`, optionally in batch mode; `extra`
 * is appended to the query string verbatim.
 */
export function reconnect(streamId: string, after: string, batch = false, extra = '') {
  return streamGET(
    new NextRequest(
      `http://localhost:3000/api/mothership/chat/stream?streamId=${streamId}&after=${after}${batch ? '&batch=true' : ''}${extra}`
    ),
    { params: Promise.resolve({}) }
  )
}

/**
 * The worker frames for the complete ten-part answer the trimmed-ring run streamed, ending in
 * `complete`.
 */
export function fullResponse(streamId: string) {
  return [
    workerFrame(streamId, 1, 'session', { kind: 'start' }),
    workerFrame(streamId, 2, 'text', {
      channel: 'assistant',
      text: 'part 1 part 2 part 3 part 4 part 5 part 6 part 7 part 8 part 9 part 10 ',
      textOffset: 0,
    }),
    workerFrame(streamId, 3, 'complete', { status: 'complete' }),
  ]
}

/**
 * Closes the worker and restores `inheritedEnv` after the file. Runs whether or not the suite
 * does, so a skipped suite never leaks the worker or env.
 */
export function registerWorkerTeardown(
  worker: ReplayWorker,
  inheritedEnv: Record<string, string | undefined>
) {
  afterAll(async () => {
    await new Promise<void>((resolve) => worker.server.close(() => resolve()))
    for (const [key, value] of Object.entries(inheritedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

/** The user, workspace and chat the suite reconnects as; call inside its `describe`. */
export function registerChatFixture(worker: ReplayWorker) {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Replay gap fixture',
      email: `${userId}@replay-gap.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Replay gap fixture',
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

  beforeEach(() => {
    worker.requests.length = 0
    worker.reply = { status: 200, frames: [] }
  })

  // eslint-disable-next-line vitest/no-duplicate-hooks -- registerChatFixture and registerWorkerTeardown are separate exports; each registers its own teardown
  afterAll(async () => {
    await db.delete(copilotRuns).where(eq(copilotRuns.chatId, chatId))
    await db.delete(copilotChats).where(eq(copilotChats.id, chatId))
    await db.delete(permissions).where(eq(permissions.userId, userId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
    await closeRedisConnection()
  })
}
