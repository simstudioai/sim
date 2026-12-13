/** Taking over an abandoned run: re-running its tool, racing a reconnect, and refusing a held or revoked run. */
import { authMock } from '@sim/testing/mocks/auth.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { afterAll, describe, expect, it, vi } from 'vitest'

const { inheritedEnv, worker } = await vi.hoisted(async () => {
  const { createServer } = await import('node:http')
  const worker = {
    requests: [] as Array<{ path: string; body: Record<string, unknown> }>,
    /** SSE frames per worker path, per stream: other suites' runs never get this worker's reply. */
    replies: new Map<string, Record<string, unknown[]>>(),
  }
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    const streamId = String(body.messageId ?? body.streamId ?? '')
    const path = request.url ?? ''
    if (path === '/api/streams/explicit-abort') {
      worker.requests.push({ path, body })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ settled: true }))
      return
    }
    const frames = worker.replies.get(streamId)?.[path]
    if (!frames) {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'Run not found' }))
      return
    }
    worker.requests.push({ path, body })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const frame of frames) response.write(`data: ${JSON.stringify(frame)}\n\n`)
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const inheritedEnv = {
    SIM_AGENT_API_URL: process.env.SIM_AGENT_API_URL,
  }
  process.env.SIM_AGENT_API_URL = `http://127.0.0.1:${port}`
  return { inheritedEnv, worker: Object.assign(worker, { server }) }
})

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/core/config/env-flags', () => envFlagsMock)
vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
/**
 * Recovery's own workspace re-check runs only after authorization passed; `beforeRecheck` lets
 * a test change real access at exactly that point.
 */
const { workspacePermission } = vi.hoisted(() => ({
  workspacePermission: {
    rechecks: 0,
    beforeRecheck: undefined as (() => Promise<void>) | undefined,
  },
}))
vi.mock('@/lib/workspaces/permissions/utils', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/workspaces/permissions/utils')>()
  return {
    ...original,
    getUserEntityPermissions: async (
      ...args: Parameters<typeof original.getUserEntityPermissions>
    ) => {
      workspacePermission.rechecks++
      await workspacePermission.beforeRecheck?.()
      return original.getUserEntityPermissions(...args)
    },
  }
})

import { db } from '@sim/db'
import { copilotAsyncToolCalls, copilotChats, copilotRuns, permissions } from '@sim/db/schema'
import { sleep } from '@sim/utils/helpers'
import { toRecord } from '@sim/utils/object'
import { and, eq, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { getRedisClient } from '@/lib/core/config/redis'
import { REVOKED_RUN_ERROR } from '@/lib/mothership/async-runs/orphaned-runs'
import { takeOverAbandonedRuns } from '@/lib/mothership/request/application/abandoned-runs'
import {
  expectResumedSuccess,
  registerTakeoverFixture,
  requestsFor,
  runAbandonedMidTool,
  storedRun,
  storedTool,
  userId,
  waitForTerminal,
  workspaceId,
} from '@/lib/mothership/request/application/abandoned-runs.test-helpers'
import { chatStreamLockKey } from '@/lib/mothership/request/session/controller-lease'
import { GET as streamGET } from '@/app/api/mothership/chat/stream/route'

/** Runs whether or not the suite does, so a skipped suite never leaks the worker or env. */
afterAll(async () => {
  await new Promise<void>((resolve) => worker.server.close(() => resolve()))
  for (const [key, value] of Object.entries(inheritedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('taking over a run whose controller died', () => {
  registerTakeoverFixture({ worker, workspacePermission })

  it('re-runs the tool its dead controller was executing and finishes the run', async () => {
    const { streamId, runId, toolCallId } = await runAbandonedMidTool()

    await takeOverAbandonedRuns()

    expect(await waitForTerminal(runId)).toBe('complete')
    expect(requestsFor(streamId, '/api/mothership')).toHaveLength(1)
    expectResumedSuccess(streamId)
    const tool = await storedTool(toolCallId)
    expect(tool.status).toBe('completed')
    expect(tool.attempts).toBe(2)
    expect(tool.ownerToken).not.toBe('dead-controller')
  })

  it('never takes over a run whose controller still holds its chat', async () => {
    const { chatId, streamId, runId, toolCallId } = await runAbandonedMidTool()
    const before = await storedRun(runId)
    const lock = String(toRecord(before.requestContext).controllerToken)
    await getRedisClient().set(chatStreamLockKey(chatId), lock, 'EX', 60)
    try {
      await takeOverAbandonedRuns()
      await sleep(500)

      expect(requestsFor(streamId, '/api/mothership')).toHaveLength(0)
      expect(await storedRun(runId)).toEqual(before)
      expect((await storedTool(toolCallId)).attempts).toBe(1)
    } finally {
      await getRedisClient().del(chatStreamLockKey(chatId))
      await db.update(copilotRuns).set({ status: 'cancelled' }).where(eq(copilotRuns.id, runId))
    }
  })

  it('waits for a still-leased Sim tool to lapse before taking the run over', async () => {
    const { streamId, runId, toolCallId } = await runAbandonedMidTool({ leaseLive: true })

    await takeOverAbandonedRuns()
    await sleep(500)
    expect(requestsFor(streamId, '/api/mothership')).toHaveLength(0)
    expect((await storedTool(toolCallId)).attempts).toBe(1)

    await db
      .update(copilotAsyncToolCalls)
      .set({ executionLeaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
    await takeOverAbandonedRuns()

    expect(await waitForTerminal(runId)).toBe('complete')
    expectResumedSuccess(streamId)
    expect((await storedTool(toolCallId)).attempts).toBe(2)
  })

  it('starts one controller when a browser reconnect races the takeover', async () => {
    const { streamId, runId, toolCallId } = await runAbandonedMidTool()

    const [reconnect] = await Promise.all([
      streamGET(
        new NextRequest(
          `http://localhost:3000/api/mothership/chat/stream?streamId=${streamId}&after=0`
        ),
        { params: Promise.resolve({}) }
      ),
      takeOverAbandonedRuns(),
    ])
    await reconnect.body?.cancel()

    expect(await waitForTerminal(runId)).toBe('complete')
    expect(requestsFor(streamId, '/api/mothership')).toHaveLength(1)
    expectResumedSuccess(streamId)
    expect((await storedTool(toolCallId)).attempts).toBe(2)
  })

  it('settles the run as an error and stops the worker once its user lost access', async () => {
    const { chatId, streamId, runId, toolCallId } = await runAbandonedMidTool()
    await db
      .delete(permissions)
      .where(and(eq(permissions.userId, userId), eq(permissions.entityId, workspaceId)))

    await takeOverAbandonedRuns()

    const run = await storedRun(runId)
    expect(run.status).toBe('error')
    expect(run.error).toBe(REVOKED_RUN_ERROR)
    expect(requestsFor(streamId, '/api/mothership')).toHaveLength(0)
    expect(requestsFor(streamId, '/api/streams/explicit-abort')).toHaveLength(1)
    expect((await storedTool(toolCallId)).attempts).toBe(1)
    const [chat] = await db
      .select({ conversationId: copilotChats.conversationId })
      .from(copilotChats)
      .where(eq(copilotChats.id, chatId))
    expect(chat.conversationId).toBeNull()
  })
})
