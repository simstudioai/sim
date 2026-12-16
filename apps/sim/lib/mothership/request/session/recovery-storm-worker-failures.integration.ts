/** Recovery storm: a live chat lock blocks takeover, and a failing worker ends the run. */

import { authMock } from '@sim/testing/mocks/auth.mock'
import { describe, expect, it, vi } from 'vitest'
import {
  createRecoveryHarness,
  type RunFixture,
} from '@/lib/mothership/request/session/recovery-storm.test-helpers'

const { inheritedEnv, worker } = await vi.hoisted(async () => {
  const { toRecord } = await import('@sim/utils/object')
  const { createServer } = await import('node:http')
  const worker = {
    runs: new Map<string, RunFixture>(),
    /** The backoff each successful takeover persisted, in claim order, by run id. */
    claims: new Map<string, { attempts: number; claimedAt: number; notBefore: number }[]>(),
    unexpectedRequests: [] as { path: string; reason: string }[],
  }
  const server = createServer(async (request, response) => {
    let body: Record<string, unknown>
    try {
      let raw = ''
      request.setEncoding('utf8')
      for await (const chunk of request) raw += chunk
      body = toRecord(JSON.parse(raw))
    } catch {
      worker.unexpectedRequests.push({ path: request.url ?? '', reason: 'malformed_body' })
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'Run not found' }))
      return
    }
    const fixture = typeof body.messageId === 'string' ? worker.runs.get(body.messageId) : undefined
    if (
      !fixture ||
      (request.url !== '/api/mothership' && request.url !== '/api/streams/explicit-abort')
    ) {
      worker.unexpectedRequests.push({
        path: request.url ?? '',
        reason: fixture ? 'unknown_path' : 'unknown_stream',
      })
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'Run not found' }))
      return
    }
    fixture.posts.push({ path: request.url, at: Date.now() })
    if (request.url === '/api/streams/explicit-abort') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ settled: true }))
      return
    }
    if (fixture.mode === 'json500') {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'internal' }))
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (fixture.mode === 'drop') {
      response.write(`data: ${JSON.stringify(fixture.frames[0])}\n\n`)
      setTimeout(() => response.socket?.destroy(), 20)
      return
    }
    for (const frame of fixture.frames) response.write(`data: ${JSON.stringify(frame)}\n\n`)
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const inheritedEnv = {
    SIM_AGENT_API_URL: process.env.SIM_AGENT_API_URL,
  }
  /** Worker URL resolution reads this at import. */
  process.env.SIM_AGENT_API_URL = `http://127.0.0.1:${port}`
  return { inheritedEnv, worker: Object.assign(worker, { server }) }
})

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/mothership/request/lifecycle/controller-ownership', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/mothership/request/lifecycle/controller-ownership')>()
  return {
    ...actual,
    claimRunController: async (...args: Parameters<typeof actual.claimRunController>) => {
      const claimed = await actual.claimRunController(...args)
      const [{ runId, recoveryBackoff }] = args
      if (claimed) worker.claims.set(runId, [...(worker.claims.get(runId) ?? []), recoveryBackoff])
      return claimed
    },
  }
})
vi.mock('@/lib/mothership/request/session/buffer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mothership/request/session/buffer')>()
  const { getRedisClient } = await import('@/lib/core/config/redis')
  return {
    ...actual,
    appendEvents: async (...args: Parameters<typeof actual.appendEvents>) => {
      const [envelopes, scope, lease] = args
      if (envelopes.length === 0) return actual.appendEvents(...args)
      const streamId = scope?.streamId ?? envelopes[0]?.stream.streamId
      const fixture = streamId ? worker.runs.get(streamId) : undefined
      if (!fixture) {
        worker.unexpectedRequests.push({ path: 'appendEvents', reason: 'unknown_append_stream' })
        throw new Error('Append has no registered recovery fixture')
      }
      const fault = fixture.append
      const hit =
        lease &&
        fault &&
        envelopes.some(
          (envelope) =>
            envelope.type === 'tool' &&
            (fault.frames === 'any_tool' ||
              (envelope.payload as { phase?: string }).phase === 'result')
        )
      if (hit && fault.effect === 'throw') throw new Error('simulated Redis write failure')
      /** A Redis blip that outlasts the append retries, after which Redis is healthy again. */
      if (hit && fault.effect === 'throw_once') {
        fixture.append = undefined
        throw new Error('simulated transient Redis write failure')
      }
      /** The lock expires under a live controller, and nobody else holds it. */
      if (hit && fault.effect === 'lose_lease') await getRedisClient().del(lease.key)
      return actual.appendEvents(...args)
    },
    readEvents: async (...args: Parameters<typeof actual.readEvents>) => {
      const [streamId, afterCursor] = args
      const fixture = worker.runs.get(streamId)
      if (!fixture) {
        worker.unexpectedRequests.push({ path: 'readEvents', reason: 'unknown_read_stream' })
        throw new Error('Read has no registered recovery fixture')
      }
      if (fixture.recoveryRead && afterCursor === '0')
        throw new Error('simulated Redis read failure')
      return actual.readEvents(...args)
    },
  }
})

import { generateId } from '@sim/utils/id'
import { getRedisClient } from '@/lib/core/config/redis'
import { chatStreamLockKey } from '@/lib/mothership/request/session/controller-lease'

const { orphanedRun, storedRun, reconnect, registerChatFixture } = createRecoveryHarness(
  worker,
  inheritedEnv
)

describe('reconnecting to an orphaned Chat run', () => {
  registerChatFixture()
  it('never takes over a parked run whose controller still holds the chat lock', async () => {
    const run = await orphanedRun({ status: 'paused_waiting_for_tool' })
    const liveController = `${run.streamId}\n${generateId()}`
    await getRedisClient().set(chatStreamLockKey(run.chatId), liveController, 'EX', 60)
    try {
      const { turns } = await reconnect(run, {
        tails: 3,
        windowMs: 3_000,
        waitForLeaseRelease: false,
      })

      expect(turns).toHaveLength(0)
      const stored = await storedRun(run.runId)
      expect(stored.status).toBe('paused_waiting_for_tool')
      expect(stored.recoveryBackoff).toBeUndefined()
      expect(await getRedisClient().get(chatStreamLockKey(run.chatId))).toBe(liveController)
    } finally {
      await getRedisClient().del(chatStreamLockKey(run.chatId))
    }
  }, 30_000)

  it.each(['json500', 'drop'] as const)(
    'ends the run after its bounded retries when the worker fails every leg (%s)',
    async (mode) => {
      const run = await orphanedRun({ mode })
      const { turns } = await reconnect(run, { windowMs: 20_000 })

      expect(turns).toHaveLength(4)
      expect((await storedRun(run.runId)).status).toBe('error')
    },
    60_000
  )
})
