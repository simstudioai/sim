/** Replay gap: a stalled replay held open, and a replay end reason Sim does not know. */
import { authMock } from '@sim/testing/mocks/auth.mock'
import { describe, expect, it, vi } from 'vitest'
import {
  dataFrames,
  liveRunWithTrimmedRing,
  reconnect,
  registerChatFixture,
  registerWorkerTeardown,
  workerFrame,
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

registerWorkerTeardown(worker, inheritedEnv)

describe('reconnects past the replay ring', () => {
  registerChatFixture(worker)
  it('holds a stalled replay open before the client re-attaches', async () => {
    const { streamId } = await liveRunWithTrimmedRing()
    worker.reply.frames = [
      workerFrame(streamId, 1, 'text', { channel: 'assistant', text: 'so far', textOffset: 0 }),
      workerFrame(streamId, 2, 'run', { kind: 'replay_end', reason: 'stalled', textLength: 6 }),
    ]

    const startedAt = Date.now()
    const frames = dataFrames(await (await reconnect(streamId, '0')).text())

    expect(frames.map((frame) => frame.type)).toEqual(['text'])
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(9_000)
  })

  it('ends a replay whose end reason it does not know without a run event or an error', async () => {
    const { streamId } = await liveRunWithTrimmedRing()
    worker.reply.frames = [
      workerFrame(streamId, 1, 'text', { channel: 'assistant', text: 'so far', textOffset: 0 }),
      workerFrame(streamId, 2, 'run', { kind: 'replay_end', reason: 'drained', textLength: 6 }),
    ]

    const frames = dataFrames(await (await reconnect(streamId, '0')).text())

    expect(frames.map((frame) => frame.type)).toEqual(['text'])
  })
})
