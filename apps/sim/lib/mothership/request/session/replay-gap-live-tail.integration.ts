/** Replay gap: parked and stalled replays, and live tails whose ring restarts or loses its head. */
import { authMock } from '@sim/testing/mocks/auth.mock'
import { describe, expect, it, vi } from 'vitest'
import {
  appendText,
  chatId,
  dataFrames,
  fullResponse,
  liveRunWithTrimmedRing,
  reconnect,
  registerChatFixture,
  registerWorkerTeardown,
  userId,
  workerFrame,
  workspaceId,
} from '@/lib/mothership/request/session/replay-gap.test-helpers'

const { inheritedEnv, worker } = await vi.hoisted(async () => {
  const { createServer } = await import('node:http')
  const worker = {
    requests: [] as Array<Record<string, unknown>>,
    /** What the replay endpoint answers: an HTTP status, or SSE frames. */
    reply: { status: 200, frames: [] as unknown[] },
  }
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    if (request.url !== '/api/streams/replay') {
      response.writeHead(404).end()
      return
    }
    worker.requests.push(JSON.parse(body))
    if (worker.reply.status !== 200) {
      response.writeHead(worker.reply.status, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'Run not found' }))
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const frame of worker.reply.frames) response.write(`data: ${JSON.stringify(frame)}\n\n`)
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const inheritedEnv = {
    SIM_AGENT_API_URL: process.env.SIM_AGENT_API_URL,
    COPILOT_STREAM_EVENT_LIMIT: process.env.COPILOT_STREAM_EVENT_LIMIT,
  }
  process.env.SIM_AGENT_API_URL = `http://127.0.0.1:${port}`
  /** A ring this small loses the head of every stream below. */
  process.env.COPILOT_STREAM_EVENT_LIMIT = '5'
  return { inheritedEnv, worker: Object.assign(worker, { server }) }
})

vi.mock('@/lib/auth', () => authMock)

import { db } from '@sim/db'
import { copilotRuns } from '@sim/db/schema'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { getRedisClient } from '@/lib/core/config/redis'
import { MOTHERSHIP_STREAM_REPLAY_HEADER } from '@/lib/mothership/constants'

registerWorkerTeardown(worker, inheritedEnv)

describe('reconnects past the replay ring', () => {
  registerChatFixture(worker)
  it('ends a parked replay without a terminal once the run resumes', async () => {
    const { streamId, runId } = await liveRunWithTrimmedRing()
    await db
      .update(copilotRuns)
      .set({ status: 'paused_waiting_for_tool' })
      .where(eq(copilotRuns.id, runId))
    worker.reply.frames = [
      workerFrame(streamId, 1, 'text', { channel: 'assistant', text: 'so far', textOffset: 0 }),
      workerFrame(streamId, 2, 'run', { kind: 'replay_end', reason: 'parked', textLength: 6 }),
    ]

    const startedAt = Date.now()
    const response = await reconnect(streamId, '0')
    const body = response.text()
    await sleep(1_500)
    await db.update(copilotRuns).set({ status: 'active' }).where(eq(copilotRuns.id, runId))
    const frames = dataFrames(await body)

    const elapsed = Date.now() - startedAt
    expect(frames.map((frame) => frame.type)).toEqual(['text'])
    expect(elapsed).toBeGreaterThanOrEqual(1_500)
    expect(elapsed).toBeLessThan(5_000)
    expect(worker.requests).toHaveLength(1)
  })

  it('ends a stalled replay promptly once the run finishes', async () => {
    const { streamId, runId } = await liveRunWithTrimmedRing()
    worker.reply.frames = [
      workerFrame(streamId, 1, 'text', { channel: 'assistant', text: 'so far', textOffset: 0 }),
      workerFrame(streamId, 2, 'run', { kind: 'replay_end', reason: 'stalled', textLength: 6 }),
    ]

    const startedAt = Date.now()
    const body = (await reconnect(streamId, '0')).text()
    await sleep(1_000)
    await db.update(copilotRuns).set({ status: 'complete' }).where(eq(copilotRuns.id, runId))
    await body

    expect(Date.now() - startedAt).toBeLessThan(5_000)
  })

  it('ends a live tail without a terminal when its ring restarts under it', async () => {
    const streamId = generateId()
    await db.insert(copilotRuns).values({
      id: generateId(),
      executionId: generateId(),
      chatId,
      userId,
      workspaceId,
      streamId,
    })
    for (let index = 1; index <= 4; index++) await appendText(streamId, `part ${index} `)

    const response = await reconnect(streamId, '4')
    const body = response.text()
    // Let the tail reach its poll loop, past the reconnect-time gap check.
    await sleep(500)
    await getRedisClient().del(
      `mothership_stream:${streamId}:events`,
      `mothership_stream:${streamId}:seq`
    )
    await appendText(streamId, 'after expiry ')
    const frames = dataFrames(await body)

    expect(frames).toEqual([])
  })

  it('ends a live tail without a terminal when its ring loses its head under it', async () => {
    const streamId = generateId()
    await db.insert(copilotRuns).values({
      id: generateId(),
      executionId: generateId(),
      chatId,
      userId,
      workspaceId,
      streamId,
    })
    for (let index = 1; index <= 4; index++) await appendText(streamId, `part ${index} `)

    const response = await reconnect(streamId, '4')
    const body = response.text()
    await sleep(500)
    for (let index = 5; index <= 7; index++) await appendText(streamId, `part ${index} `)
    const frames = dataFrames(await body)

    expect(frames.map((frame) => frame.type)).not.toContain('complete')
    expect(response.headers.get(MOTHERSHIP_STREAM_REPLAY_HEADER)).toBeNull()
  })

  it('keeps a reader re-synced from the log on the log once a restarted ring grows past its cursor', async () => {
    const streamId = generateId()
    await db.insert(copilotRuns).values({
      id: generateId(),
      executionId: generateId(),
      chatId,
      userId,
      workspaceId,
      streamId,
    })
    for (let index = 1; index <= 4; index++) await appendText(streamId, `part ${index} `)
    worker.reply.frames = fullResponse(streamId)

    const response = await reconnect(streamId, '2', false, '&source=log')
    const frames = dataFrames(await response.text())

    expect(response.headers.get(MOTHERSHIP_STREAM_REPLAY_HEADER)).toBe('log')
    expect(frames.map((frame) => frame.type)).toEqual(['session', 'text', 'complete'])
  })
})
