/** A turn streaming far past its replay budget, against real Redis and PostgreSQL. */
import { db } from '@sim/db'
import { copilotRuns } from '@sim/db/schema'
import { authMock } from '@sim/testing/mocks/auth.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'

const { inheritedEnv, worker } = await vi.hoisted(async () => {
  const { createServer: createHttpServer } = await import('node:http')
  const abortRequests: Array<Record<string, unknown>> = []
  const hooks = {
    onAbort: undefined as (() => Promise<void>) | undefined,
    /** The read-only replay's answer; a worker that does not know the run by default. */
    replay: { status: 404, frames: [] as unknown[] },
    /** How many coming reads of the controller's own lease fail, as a Redis error would. */
    leaseReadFailures: 0,
  }
  const replayRequests: Array<Record<string, unknown>> = []
  const server = createHttpServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    if (request.url === '/api/streams/replay') {
      replayRequests.push(JSON.parse(body))
      if (hooks.replay.status !== 200) {
        response.writeHead(hooks.replay.status, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: 'Run not found' }))
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const frame of hooks.replay.frames) response.write(`data: ${JSON.stringify(frame)}\n\n`)
      response.end('data: [DONE]\n\n')
      return
    }
    if (request.url === '/api/streams/explicit-abort') {
      abortRequests.push(JSON.parse(body))
      await hooks.onAbort?.()
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ settled: true }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const inheritedEnv = {
    SIM_AGENT_API_URL: process.env.SIM_AGENT_API_URL,
  }
  /** Worker URL resolution reads this at import. */
  process.env.SIM_AGENT_API_URL = `http://127.0.0.1:${port}`
  return {
    inheritedEnv,
    worker: {
      server,
      abortRequests,
      replayRequests,
      hooks,
      /** Events, or steps to run between them, that the scripted worker streams in order. */
      script: [] as unknown[],
      /** Controller lifecycles started, and what each sink call threw. */
      runs: [] as Array<{
        dispatched: unknown[]
        sinkErrors: unknown[]
        recoveredEvents?: unknown[]
      }>,
    },
  }
})

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/mothership/request/session/controller-lease', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/mothership/request/session/controller-lease')>()
  return {
    ...actual,
    assertChatStreamLease: async (...args: Parameters<typeof actual.assertChatStreamLease>) => {
      if (worker.hooks.leaseReadFailures > 0) {
        worker.hooks.leaseReadFailures--
        throw new Error('simulated Redis read failure')
      }
      return actual.assertChatStreamLease(...args)
    },
  }
})
vi.mock('@/lib/mothership/request/lifecycle/run', () => ({
  /**
   * Stands in for the worker leg: forwards each scripted event to the controller's
   * sink and dispatches it only once the sink accepted it, as the real loop does.
   */
  runCopilotLifecycle: async (
    _payload: unknown,
    options: {
      onEvent?: (event: unknown) => Promise<void>
      abortSignal?: AbortSignal
      recovery?: { events: unknown[] }
    }
  ) => {
    const run = {
      dispatched: [] as unknown[],
      sinkErrors: [] as unknown[],
      recoveredEvents: options.recovery?.events,
    }
    worker.runs.push(run)
    for (const event of worker.script) {
      if (typeof event === 'function') {
        await event(options)
        continue
      }
      try {
        await options.onEvent?.(event)
      } catch (error) {
        run.sinkErrors.push(error)
        break
      }
      run.dispatched.push(event)
    }
    return {
      success: run.sinkErrors.length === 0,
      cancelled: options.abortSignal?.aborted ?? false,
      content: '',
      contentBlocks: [],
      toolCalls: [],
    }
  },
}))

import { NextRequest } from 'next/server'
import { closeRedisConnection, getRedisClient } from '@/lib/core/config/redis'
import { getRedisBudgetKeys, getRedisBudgetLimits } from '@/lib/core/redis/byte-budget.server'
import {
  dataFrames,
  storedMembers,
  text,
  useReplayBudgetTurnFixture,
} from '@/lib/mothership/request/session/replay-budget.test-helpers'
import { GET as streamGET } from '@/app/api/mothership/chat/stream/route'

afterAll(async () => {
  await closeRedisConnection()
  await new Promise<void>((resolve) => worker.server.close(() => resolve()))
  for (const [key, value] of Object.entries(inheritedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('a turn whose stream exhausts its replay budget', () => {
  const { userId, chatId, runTurn } = useReplayBudgetTurnFixture(worker)

  it('streams far past the owner budget without refusing, retaining a bounded contiguous tail', async () => {
    const { maxOwnerBytes, maxUserBytes } = getRedisBudgetLimits('copilot_stream')
    const chunk = 'x'.repeat(4 * 1024)
    const eventCount = Math.ceil((maxOwnerBytes * 1.3) / chunk.length)
    const { streamId, runId, frames } = await runTurn(
      Array.from({ length: eventCount }, (_, index) => text(`${index}:${chunk}`))
    )

    expect(frames.map((frame) => frame.type)).not.toContain('error')
    expect(frames.at(-1)).toMatchObject({ type: 'complete', payload: { status: 'complete' } })
    const [stored] = await db.select().from(copilotRuns).where(eq(copilotRuns.id, runId))
    expect(stored.status).toBe('complete')

    const members = await storedMembers(streamId)
    const retainedBytes = members.reduce((sum, member) => sum + Buffer.byteLength(member), 0)
    const [ownerBudgetKey, userBudgetKey] = getRedisBudgetKeys({
      kind: 'copilot_stream',
      id: streamId,
      userId,
    })
    expect(Number(await getRedisClient().get(ownerBudgetKey))).toBe(retainedBytes)
    expect(retainedBytes).toBeLessThan(maxOwnerBytes)
    expect(Number(await getRedisClient().get(userBudgetKey))).toBeLessThan(maxUserBytes)

    const seqs = members.map((member) => JSON.parse(member).seq as number)
    const oldestSeq = seqs[0]
    const latestSeq = seqs.at(-1)!
    expect(oldestSeq).toBeGreaterThan(1)
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, index) => oldestSeq + index))

    const reconnect = async (after: number) =>
      dataFrames(
        await (
          await streamGET(
            new NextRequest(
              `http://localhost:3000/api/mothership/chat/stream?streamId=${streamId}&after=${after}`
            ),
            { params: Promise.resolve({}) }
          )
        ).text()
      )
    // A headless ring is re-synced from the log; this worker lacks the run, so replay_gap.
    worker.replayRequests.length = 0
    const inRange = await reconnect(oldestSeq - 1)
    expect(
      inRange.map((frame) => [frame.type, frame.payload.code ?? frame.payload.reason])
    ).toEqual([
      ['error', 'replay_gap'],
      ['complete', 'replay_gap'],
    ])
    const behind = await reconnect(oldestSeq - 2)
    expect(behind.map((frame) => [frame.type, frame.payload.code ?? frame.payload.reason])).toEqual(
      [
        ['error', 'replay_gap'],
        ['complete', 'replay_gap'],
      ]
    )
    expect(behind[0].payload.data).toEqual({
      oldestAvailableSeq: oldestSeq,
      requestedAfterSeq: oldestSeq - 2,
    })
    expect(behind[0].seq).toBe(latestSeq + 1)
    expect(worker.replayRequests).toEqual([
      { streamId, chatId, userId },
      { streamId, chatId, userId },
    ])
  }, 180_000)

  it("is not refused for bytes the user's workflow runs hold", async () => {
    const [, executionUserKey] = getRedisBudgetKeys({
      kind: 'execution',
      id: generateId(),
      userId,
    })
    await getRedisClient().set(
      executionUserKey,
      getRedisBudgetLimits('execution').maxUserBytes,
      'EX',
      300
    )
    try {
      const { runId, frames } = await runTurn([text('The digest is ready.')])

      expect(frames.map((frame) => frame.type)).not.toContain('error')
      expect(frames.at(-1)).toMatchObject({ type: 'complete', payload: { status: 'complete' } })
      const [stored] = await db.select().from(copilotRuns).where(eq(copilotRuns.id, runId))
      expect(stored.status).toBe('complete')
    } finally {
      await getRedisClient().del(executionUserKey)
    }
  })
})
