/** The leased Chat stream writer and its replay ring, against real Redis. */
import { authMock } from '@sim/testing/mocks/auth.mock'
import { toRecord } from '@sim/utils/object'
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

import { generateId } from '@sim/utils/id'
import { closeRedisConnection, getRedisClient } from '@/lib/core/config/redis'
import { getRedisBudgetKeys, getRedisBudgetLimits } from '@/lib/core/redis/byte-budget.server'
import { createStreamingContext } from '@/lib/mothership/request/context/request-context'
import { restoreStreamingContext } from '@/lib/mothership/request/context/restore'
import { appendEvents, readEvents } from '@/lib/mothership/request/session/buffer'
import {
  type ChatStreamLease,
  chatStreamLockKey,
  StreamControllerSupersededError,
} from '@/lib/mothership/request/session/controller-lease'
import { createEvent, eventToStreamEvent } from '@/lib/mothership/request/session/event'
import {
  MB,
  storedMembers,
  text,
  toolCall,
} from '@/lib/mothership/request/session/replay-budget.test-helpers'
import { STREAM_STRING_PREVIEW_UNITS } from '@/lib/mothership/request/session/replay-compaction'
import type { StreamEvent } from '@/lib/mothership/request/session/types'
import { StreamWriter } from '@/lib/mothership/request/session/writer'
import type { StreamingContext } from '@/lib/mothership/request/types'
import { readCallActivity } from '@/lib/mothership/tools/activity'

/** A writer that owns a real chat lock, with the frames it delivers to its client. */
async function leasedWriter(options: { lease?: ChatStreamLease; ownLock?: boolean } = {}) {
  const streamId = generateId()
  const lease = options.lease ?? {
    key: chatStreamLockKey(generateId()),
    value: `${streamId}\n${generateId()}`,
  }
  if (options.ownLock !== false) await getRedisClient().set(lease.key, lease.value, 'EX', 60)
  const writer = new StreamWriter({
    streamId,
    requestId: generateId(),
    userId: generateId(),
    lease,
  })
  const delivered: string[] = []
  const client = new ReadableStream<Uint8Array>({
    start: (controller) => writer.attach(controller),
  })
  const received = client.pipeTo(
    new WritableStream({
      write: (chunk) => {
        delivered.push(
          new TextDecoder()
            .decode(chunk)
            .replace(/^data: /, '')
            .trim()
        )
      },
    })
  )
  /** The frames the client received, once the writer has closed its stream. */
  const frames = async () => {
    await received
    return delivered
  }
  return { streamId, writer, frames }
}

afterAll(async () => {
  await closeRedisConnection()
  await new Promise<void>((resolve) => worker.server.close(() => resolve()))
  for (const [key, value] of Object.entries(inheritedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('leased Chat stream writer with Redis', () => {
  it('delivers and persists the same bounded copy of a 2 MB tool call, leaving the dispatched event whole', async () => {
    const { streamId, writer, frames } = await leasedWriter()
    const stdout = 'o'.repeat(2 * MB)
    const call = toolCall('call-large', 'cli_logs_get', {
      activity: { id: 'activity-1', title: 'Reading logs' },
      command: 'logs get --run latest',
      stdout,
    })

    await writer.publish(text('before '))
    await writer.publish(call)
    await writer.publish(text('after'))
    await writer.close()

    expect(await frames()).toEqual(await storedMembers(streamId))
    const replayed = await readEvents(streamId, '0')
    expect(replayed.map((envelope) => envelope.seq)).toEqual([1, 2, 3])
    const payload = toRecord(replayed[1].payload)
    expect(payload).toMatchObject({
      toolCallId: 'call-large',
      toolName: 'cli_logs_get',
      phase: 'call',
      arguments: {
        activity: { id: 'activity-1', title: 'Reading logs' },
        command: 'logs get --run latest',
        stdout: `${stdout.slice(0, STREAM_STRING_PREVIEW_UNITS)}…[truncated, 2 MB total]`,
      },
    })
    expect(toRecord(call.payload).arguments).toMatchObject({ stdout })
  })

  it('publishes a bounded preview of a committed 1.6 MB tool result and keeps persisting later events', async () => {
    const { streamId, writer, frames } = await leasedWriter()
    const resources = [{ type: 'file', id: 'file-1', title: 'report.csv' }]

    await writer.publish({
      type: 'tool',
      payload: {
        toolCallId: 'call-result',
        toolName: 'run_code',
        executor: 'sim',
        mode: 'async',
        phase: 'result',
        success: true,
        status: 'success',
        output: { stdout: 'r'.repeat(1.6 * MB), exitCode: 0, resources },
      },
    })
    await writer.publish(text('The report is ready.'))
    await writer.close()

    expect(await frames()).toEqual(await storedMembers(streamId))
    const replayed = await readEvents(streamId, '0')
    expect(replayed.map((envelope) => envelope.type)).toEqual(['tool', 'text'])
    expect(toRecord(replayed[0].payload)).toMatchObject({
      success: true,
      status: 'success',
      output: {
        exitCode: 0,
        resources,
        stdout: `${'r'.repeat(STREAM_STRING_PREVIEW_UNITS)}…[truncated, 1.6 MB total]`,
      },
    })
  })

  it('restores the same tool calls, text, and activity from a compacted buffer as from the full events, without dispatching', async () => {
    const { streamId, writer } = await leasedWriter()
    const workflowArgs = {
      workflowId: generateId(),
      input: { rows: 'w'.repeat(400 * 1024) },
    }
    const events: StreamEvent[] = [
      text('Checking the logs. '),
      toolCall('call-logs', 'cli_logs_get', {
        activity: { id: 'activity-logs', title: 'Reading logs' },
        command: 'logs get',
        stdout: 'l'.repeat(2 * MB),
      }),
      {
        type: 'tool',
        payload: {
          toolCallId: 'call-logs',
          toolName: 'cli_logs_get',
          executor: 'sim',
          mode: 'async',
          phase: 'result',
          success: true,
          status: 'success',
          output: { stdout: 'l'.repeat(1.6 * MB), exitCode: 0 },
        },
      },
      toolCall('call-workflow', 'run_workflow', workflowArgs, 'client'),
      text('Done.'),
    ]
    for (const event of events) await writer.publish(event)
    await writer.close()

    const restore = async (source: readonly StreamEvent[]): Promise<StreamingContext> => {
      const context = createStreamingContext({ messageId: streamId })
      await restoreStreamingContext(source, context, { userId: generateId(), workflowId: '' })
      return context
    }
    const summary = (context: StreamingContext) => ({
      text: context.accumulatedContent,
      calls: [...context.toolCalls.values()].map((call) => ({
        id: call.id,
        name: call.name,
        status: call.status,
        activity: readCallActivity(call),
      })),
      pending: context.pendingToolPromises.size,
    })
    const fromBuffer = await restore((await readEvents(streamId, '0')).map(eventToStreamEvent))
    const fromFull = await restore(events)

    expect(summary(fromBuffer)).toEqual(summary(fromFull))
    expect(summary(fromBuffer).pending).toBe(0)
    expect(JSON.stringify(fromBuffer.toolCalls.get('call-workflow')?.params)).toBe(
      JSON.stringify(workflowArgs)
    )
  })

  it('still refuses a controller whose lease was taken over', async () => {
    const lease = { key: chatStreamLockKey(generateId()), value: `stale\n${generateId()}` }
    await getRedisClient().set(lease.key, `successor\n${generateId()}`, 'EX', 60)
    const { writer, frames } = await leasedWriter({ lease, ownLock: false })

    const published = writer.publish(text('from the stale controller'))

    await expect(published).rejects.toBeInstanceOf(StreamControllerSupersededError)
    await expect(writer.close()).rejects.toBeInstanceOf(StreamControllerSupersededError)
    expect(await frames()).toEqual([])
  })
})

describe('the replay ring trimmed past its byte target', () => {
  /** A ring whose counter is already past the byte target, as after a long run. */
  async function overTargetRing(seqs: number[]) {
    const streamId = generateId()
    const [ownerBudgetKey] = getRedisBudgetKeys({ kind: 'copilot_stream', id: streamId })
    const persisted = await appendEvents(
      seqs.map((seq) => textEvent(streamId, seq)),
      { streamId }
    )
    expect(persisted).toEqual({ persisted: true })
    const { maxOwnerBytes } = getRedisBudgetLimits('copilot_stream')
    await getRedisClient().set(ownerBudgetKey, maxOwnerBytes - MB, 'EX', 3600)
    return { streamId, ownerBudgetKey }
  }

  function textEvent(streamId: string, seq: number) {
    return createEvent({
      streamId,
      cursor: String(seq),
      seq,
      requestId: 'replay-trim',
      type: 'text',
      payload: { channel: 'assistant', text: `part ${String(seq).padStart(6, '0')}` },
    })
  }

  const seqsOf = async (streamId: string) =>
    (await storedMembers(streamId)).map((member) => JSON.parse(member).seq as number)
  const bytesOf = (members: string[]) =>
    members.reduce((sum, member) => sum + Buffer.byteLength(member), 0)

  it('trims a replayed member below the ring with it, leaving a contiguous tail', async () => {
    const { streamId, ownerBudgetKey } = await overTargetRing([2, 3])
    const before = Number(await getRedisClient().get(ownerBudgetKey))
    const dropped = await storedMembers(streamId)
    const newest = textEvent(streamId, 4)

    expect(await appendEvents([textEvent(streamId, 1), newest], { streamId })).toEqual({
      persisted: true,
    })

    expect(await seqsOf(streamId)).toEqual([4])
    expect(Number(await getRedisClient().get(ownerBudgetKey))).toBe(
      before + Buffer.byteLength(JSON.stringify(newest)) - bytesOf(dropped)
    )
  })

  it('catches an oversized ring up over several appends', async () => {
    const seqs = Array.from({ length: 6000 }, (_, index) => index + 1)
    const { streamId, ownerBudgetKey } = await overTargetRing(seqs)

    await appendEvents([textEvent(streamId, 6001)], { streamId })
    const afterFirst = await seqsOf(streamId)
    expect(afterFirst.length).toBeGreaterThan(1)
    expect(afterFirst).toEqual(
      Array.from({ length: afterFirst.length }, (_, index) => 6001 - afterFirst.length + 1 + index)
    )

    await appendEvents([textEvent(streamId, 6002)], { streamId })
    expect(await seqsOf(streamId)).toEqual([6002])
    expect(Number(await getRedisClient().get(ownerBudgetKey))).toBeLessThan(
      getRedisBudgetLimits('copilot_stream').maxOwnerBytes - MB
    )
  })
})
