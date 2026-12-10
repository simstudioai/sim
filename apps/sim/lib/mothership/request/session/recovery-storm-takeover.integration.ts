/** Recovery storm: an orphaned run is taken over at once, after its backoff, or with a fresh budget. */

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

import {
  MAX_RECOVERY_ATTEMPTS,
  RECOVERY_BUDGET_RESET_MS,
} from '@/lib/mothership/request/lifecycle/controller-ownership'

const { orphanedRun, storedRun, reconnect, registerChatFixture } = createRecoveryHarness(
  worker,
  inheritedEnv
)

describe('reconnecting to an orphaned Chat run', () => {
  registerChatFixture()
  it.each(['active', 'paused_waiting_for_tool'] as const)(
    'takes over an orphaned %s run at once and completes it',
    async (status) => {
      const run = await orphanedRun({ status })

      const { startedAt, turns } = await reconnect(run, { windowMs: 10_000 })

      expect(turns).toHaveLength(1)
      expect(turns[0].at - startedAt).toBeLessThan(1_000)
      const stored = await storedRun(run.runId)
      expect(stored.status).toBe('complete')
      expect(stored.recoveryBackoff).toMatchObject({ attempts: 1 })
    },
    30_000
  )

  it('waits out the backoff of a recent takeover, then takes over and completes the run', async () => {
    const now = Date.now()
    const notBefore = now + 3_000
    const run = await orphanedRun({
      recoveryBackoff: { attempts: 2, claimedAt: now - 1_000, notBefore },
    })

    const { turns } = await reconnect(run, { windowMs: 15_000 })

    expect(turns).toHaveLength(1)
    expect(turns[0].at).toBeGreaterThanOrEqual(notBefore)
    const stored = await storedRun(run.runId)
    expect(stored.status).toBe('complete')
    expect(stored.recoveryBackoff).toMatchObject({ attempts: 3 })
  }, 30_000)

  it('starts a fresh budget once the previous takeover is older than the reset window', async () => {
    const claimedAt = Date.now() - RECOVERY_BUDGET_RESET_MS - 1_000
    const run = await orphanedRun({
      recoveryBackoff: { attempts: MAX_RECOVERY_ATTEMPTS, claimedAt, notBefore: claimedAt },
    })

    const { startedAt, turns } = await reconnect(run, { windowMs: 10_000 })

    expect(turns).toHaveLength(1)
    expect(turns[0].at - startedAt).toBeLessThan(1_000)
    const stored = await storedRun(run.runId)
    expect(stored.status).toBe('complete')
    expect(stored.recoveryBackoff).toMatchObject({ attempts: 1 })
  }, 30_000)
})
