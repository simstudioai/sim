/** Replay gap: reconnects re-synced from the worker log, batch reads, and refused replays. */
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
import { generateId } from '@sim/utils/id'
import { getRedisClient } from '@/lib/core/config/redis'
import { MOTHERSHIP_STREAM_REPLAY_HEADER } from '@/lib/mothership/constants'

registerWorkerTeardown(worker, inheritedEnv)

describe('reconnects past the replay ring', () => {
  registerChatFixture(worker)
  it.each([
    ['a fresh tab reconnecting from 0', '0'],
    ['a cursor behind the retained ring', '2'],
  ])(
    're-syncs %s from the worker log instead of a partial replay or an error',
    async (_name, after) => {
      const { streamId } = await liveRunWithTrimmedRing()
      worker.reply.frames = fullResponse(streamId)

      const response = await reconnect(streamId, after)
      const frames = dataFrames(await response.text())

      expect(response.headers.get(MOTHERSHIP_STREAM_REPLAY_HEADER)).toBe('log')
      expect(worker.requests).toEqual([{ streamId, chatId, userId }])
      expect(frames.map((frame) => [frame.seq, frame.stream.cursor, frame.type])).toEqual([
        [1, '1', 'session'],
        [2, '2', 'text'],
        [3, '3', 'complete'],
      ])
      expect(frames[1].payload.text).toMatch(/^part 1 part 2 /)
    }
  )

  it('re-syncs a cursor ahead of a ring whose numbering restarted', async () => {
    const { streamId } = await liveRunWithTrimmedRing()
    await getRedisClient().del(
      `mothership_stream:${streamId}:events`,
      `mothership_stream:${streamId}:seq`
    )
    await appendText(streamId, 'after expiry ')
    worker.reply.frames = fullResponse(streamId)

    const response = await reconnect(streamId, '4')
    const frames = dataFrames(await response.text())

    expect(response.headers.get(MOTHERSHIP_STREAM_REPLAY_HEADER)).toBe('log')
    expect(frames.map((frame) => frame.type)).toEqual(['session', 'text', 'complete'])
  })

  it('serves no ring events to a batch read from a reader re-synced from the log', async () => {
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

    const response = await reconnect(streamId, '2', true, '&source=log')

    expect(await response.json()).toMatchObject({ success: true, events: [], status: 'active' })
  })

  it('re-syncs a live run whose buffer expired under a reader cursor', async () => {
    const streamId = generateId()
    await db.insert(copilotRuns).values({
      id: generateId(),
      executionId: generateId(),
      chatId,
      userId,
      workspaceId,
      streamId,
    })
    worker.reply.frames = fullResponse(streamId)

    const response = await reconnect(streamId, '6')
    const frames = dataFrames(await response.text())

    expect(response.headers.get(MOTHERSHIP_STREAM_REPLAY_HEADER)).toBe('log')
    expect(frames.map((frame) => frame.type)).toEqual(['session', 'text', 'complete'])
  })

  it('answers a finished run whose buffer expired with its terminal, not a replay', async () => {
    const streamId = generateId()
    await db.insert(copilotRuns).values({
      id: generateId(),
      executionId: generateId(),
      chatId,
      userId,
      workspaceId,
      streamId,
      status: 'complete',
    })

    const response = await reconnect(streamId, '6')
    const frames = dataFrames(await response.text())

    expect(response.headers.get(MOTHERSHIP_STREAM_REPLAY_HEADER)).toBeNull()
    expect(frames.map((frame) => [frame.type, frame.payload.status])).toEqual([
      ['complete', 'complete'],
    ])
    expect(worker.requests).toEqual([])
  })

  it('serves no ring events to a batch read the ring can no longer serve', async () => {
    const { streamId } = await liveRunWithTrimmedRing()

    const response = await reconnect(streamId, '0', true)

    expect(await response.json()).toMatchObject({ success: true, events: [], status: 'active' })
  })

  it.each([404, 401, 403])(
    'keeps the replay_gap terminal when the worker will not replay the run (%i)',
    async (status) => {
      const { streamId } = await liveRunWithTrimmedRing()
      worker.reply.status = status

      const frames = dataFrames(await (await reconnect(streamId, '2')).text())

      expect(
        frames.map((frame) => [frame.type, frame.payload.code ?? frame.payload.status])
      ).toEqual([
        ['error', 'replay_gap'],
        ['complete', 'error'],
      ])
    }
  )
})
