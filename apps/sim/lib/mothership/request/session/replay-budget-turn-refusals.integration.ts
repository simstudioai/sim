/** A turn whose stream exhausts its replay budget, against real Redis and PostgreSQL. */
import { db } from '@sim/db'
import { copilotChats, copilotRuns, workflow } from '@sim/db/schema'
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
import { readChatStream } from '@/lib/mothership/request/application/recover-stream'
import { createStreamingContext } from '@/lib/mothership/request/context/request-context'
import { finalizeStream } from '@/lib/mothership/request/lifecycle/finalize'
import { appendEvents } from '@/lib/mothership/request/session/buffer'
import {
  chatStreamLockKey,
  StreamControllerSupersededError,
} from '@/lib/mothership/request/session/controller-lease'
import { createEvent } from '@/lib/mothership/request/session/event'
import {
  REPLAY_BUDGET_EXHAUSTED_CODE,
  StreamReplayBudgetExhaustedError,
} from '@/lib/mothership/request/session/replay-budget'
import {
  dataFrames,
  MB,
  storedMembers,
  text,
  toolCall,
  useReplayBudgetTurnFixture,
} from '@/lib/mothership/request/session/replay-budget.test-helpers'
import type { StreamEvent } from '@/lib/mothership/request/session/types'
import { StreamWriter } from '@/lib/mothership/request/session/writer'
import {
  createFilePreviewAdapterState,
  processFilePreviewStreamEvent,
} from '@/lib/mothership/request/worker/file-preview-adapter'
import {
  type PendingFileIntent,
  storeFileIntent,
} from '@/lib/mothership/tools/server/files/intent-store'
import { GET as streamGET } from '@/app/api/mothership/chat/stream/route'
import { GET as mothershipChatGET } from '@/app/api/mothership/chats/[chatId]/route'

afterAll(async () => {
  await closeRedisConnection()
  await new Promise<void>((resolve) => worker.server.close(() => resolve()))
  for (const [key, value] of Object.entries(inheritedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('a turn whose stream exhausts its replay budget', () => {
  const { userId, workspaceId, chatId, runTurn } = useReplayBudgetTurnFixture(worker)
  const ownerMessage = new StreamReplayBudgetExhaustedError({
    resource: 'owner_redis_bytes',
    currentBytes: 0,
    limitBytes: 0,
    attemptedBytes: 0,
  }).userMessage

  it('ends as an error, marks its run terminal, stops the worker, and starts no recovery controller', async () => {
    const { streamId, runId, frames } = await runTurn(
      [
        toolCall('call-refused', 'cli_blocks_get', { command: `blocks get ${'b'.repeat(1024)}` }),
        text('never delivered'),
      ],
      async (streamId) => {
        const { maxOwnerBytes } = getRedisBudgetLimits('copilot_stream')
        const [ownerBudgetKey] = getRedisBudgetKeys({ kind: 'copilot_stream', id: streamId })
        /** Room for the turn's opening session frame, not for the worker's tool call. */
        await getRedisClient().set(ownerBudgetKey, String(maxOwnerBytes - 512), 'EX', 3600)
      }
    )

    expect(frames.map((frame) => [frame.type, frame.payload.code ?? frame.payload.status])).toEqual(
      [
        ['session', undefined],
        ['error', REPLAY_BUDGET_EXHAUSTED_CODE],
        ['complete', 'error'],
      ]
    )
    expect(frames[1].payload.message).toBe(ownerMessage)
    const [stored] = await db.select().from(copilotRuns).where(eq(copilotRuns.id, runId))
    expect(stored).toMatchObject({ status: 'error', error: ownerMessage })
    expect(worker.abortRequests).toEqual([expect.objectContaining({ messageId: streamId })])
    expect(await getRedisClient().get(chatStreamLockKey(chatId))).toBeNull()

    const reconnect = await streamGET(
      new NextRequest(
        `http://localhost:3000/api/mothership/chat/stream?streamId=${streamId}&after=0`
      ),
      { params: Promise.resolve({}) }
    )
    const replayed = dataFrames(await reconnect.text())
    expect(replayed.map((frame) => frame.type)).toEqual(['session', 'error', 'complete'])
    expect(replayed[1].payload.message).toBe(ownerMessage)
    expect(replayed[2].payload.status).toBe('error')

    const recovered = await readChatStream.execute({
      principal: { kind: 'session', userId, sessionId: generateId() },
      input: { streamId },
    })
    expect(recovered?.status).toBe('error')
    expect(worker.runs).toHaveLength(1)
    expect(await getRedisClient().get(chatStreamLockKey(chatId))).toBeNull()

    const [controllerRun] = worker.runs
    expect(controllerRun.dispatched).toEqual([])
    expect(controllerRun.sinkErrors[0]).toBeInstanceOf(StreamReplayBudgetExhaustedError)
  })

  it.each([
    [
      'is refused an oversized frame',
      toolCall('call-oversized', 'run_workflow', {
        workflowId: generateId(),
        input: 'w'.repeat(1.5 * MB),
      }),
    ],
    [
      'fails its worker leg',
      async () => {
        throw new Error('worker leg failed')
      },
    ],
  ])(
    "leaves its successor's stream untouched when a superseded controller %s",
    async (_label, step) => {
      const successorToken = `successor\n${generateId()}`
      const { streamId, runId, frames } = await runTurn([
        async () => {
          await getRedisClient().set(chatStreamLockKey(chatId), successorToken, 'EX', 60)
        },
        step,
      ])

      expect(frames.map((frame) => frame.type)).toEqual(['session'])
      expect(await getRedisClient().ttl(`mothership_stream:${streamId}:events`)).toBeGreaterThan(
        300
      )
      expect(await getRedisClient().get(chatStreamLockKey(chatId))).toBe(successorToken)
      const [stored] = await db.select().from(copilotRuns).where(eq(copilotRuns.id, runId))
      expect(stored.status).toBe('active')
      expect(worker.abortRequests).toEqual([])
      await getRedisClient().del(chatStreamLockKey(chatId))
    }
  )

  it('leaves a run it handed off recoverable after a transient append failure', async () => {
    let eventsKey = ''
    const { streamId, runId, frames } = await runTurn(
      [
        async () => {
          // A corrupt buffer key makes the next append fail while the lease is still held.
          await getRedisClient().set(eventsKey, 'corrupt', 'EX', 3600)
        },
        toolCall('call-unsaved', 'cli_blocks_get', { command: 'blocks get' }),
      ],
      async (id) => {
        eventsKey = `mothership_stream:${id}:events`
      }
    )

    expect(frames.map((frame) => frame.type)).toEqual(['session'])
    expect(await getRedisClient().ttl(`mothership_stream:${streamId}:events`)).toBeGreaterThan(300)
    const [stored] = await db.select().from(copilotRuns).where(eq(copilotRuns.id, runId))
    expect(stored.status).toBe('active')
    expect(worker.abortRequests).toEqual([])
  })

  it('settles a finished turn whose lease could not be read instead of handing it off', async () => {
    try {
      const { runId, frames } = await runTurn([
        text('Done.'),
        async () => {
          worker.hooks.leaseReadFailures = 1
        },
      ])

      expect(frames.at(-1)).toMatchObject({ type: 'complete', payload: { status: 'complete' } })
      const [stored] = await db.select().from(copilotRuns).where(eq(copilotRuns.id, runId))
      expect(stored.status).toBe('complete')
    } finally {
      worker.hooks.leaseReadFailures = 0
    }
  })

  it('still cleans up a finished turn whose terminal events could not be published', async () => {
    let eventsKey = ''
    const { streamId, runId } = await runTurn(
      [
        async () => {
          // A corrupt buffer key makes the terminal append fail while the lease is held.
          await getRedisClient().set(eventsKey, 'corrupt', 'EX', 3600)
        },
      ],
      async (id) => {
        eventsKey = `mothership_stream:${id}:events`
      }
    )

    const [stored] = await db.select().from(copilotRuns).where(eq(copilotRuns.id, runId))
    expect(stored.status).toBe('complete')
    expect(await getRedisClient().ttl(`mothership_stream:${streamId}:events`)).toBeLessThanOrEqual(
      300
    )
  })

  it('completes a turn that previews a file larger than one replay write', async () => {
    const editToolCallId = generateId()
    const previewToolCallId = generateId()
    const toolFrame = (payload: Record<string, unknown>): StreamEvent =>
      ({
        type: 'tool',
        payload: {
          toolCallId: editToolCallId,
          toolName: 'apply_file_edit',
          executor: 'sim',
          mode: 'async',
          ...payload,
        },
      }) as StreamEvent
    const { runId, frames } = await runTurn([
      async (options: { onEvent?: (event: unknown) => Promise<void> }) => {
        // The real preview adapter, fed the worker's patch of a 1.2 MB stored file.
        const fileId = generateId()
        const anchor = { strategy: 'anchored', mode: 'insert_after', anchor: 'ANCHOR' }
        await storeFileIntent(workspaceId, fileId, {
          operation: 'patch',
          fileId,
          workspaceId,
          userId,
          fileRecord: {} as PendingFileIntent['fileRecord'],
          existingContent: `ANCHOR\n${'existing line of the stored file\n'.repeat(40_000)}`,
          edit: anchor,
          createdAt: Date.now(),
        })
        const context = createStreamingContext()
        context.activeFileIntents.set('', {
          toolCallId: previewToolCallId,
          operation: 'patch',
          target: { kind: 'file_id', fileId, fileName: 'large.md' },
          edit: anchor,
        })
        const state = createFilePreviewAdapterState()
        const preview = (streamEvent: StreamEvent) =>
          processFilePreviewStreamEvent({
            streamId: generateId(),
            streamEvent,
            context,
            execContext: { userId, workflowId: '', workspaceId },
            options: { onEvent: (event) => options.onEvent?.(event) },
            state,
          })
        await preview(toolFrame({ phase: 'args_delta', argumentsDelta: '{"content":"' }))
        for (let chunk = 0; chunk < 3; chunk++) {
          await preview(
            toolFrame({ phase: 'args_delta', argumentsDelta: `inserted line ${chunk}` })
          )
        }
        await preview(toolFrame({ phase: 'result', success: true, status: 'success' }))
      },
      text('The file is updated.'),
    ])

    expect(frames.map((frame) => frame.type)).not.toContain('error')
    expect(frames.at(-1)).toMatchObject({ type: 'complete', payload: { status: 'complete' } })
    expect(frames.some((frame) => frame.payload.previewPhase === 'file_preview_complete')).toBe(
      true
    )
    const [stored] = await db.select().from(copilotRuns).where(eq(copilotRuns.id, runId))
    expect(stored.status).toBe('complete')
  })

  /**
   * An unfinished run with no live controller whose ring a byte trim has advanced past
   * its head: seqs 1–2 are gone and 3–4 remain.
   */
  async function trimmedRecoverableStream() {
    const streamId = generateId()
    const request = {
      message: 'Summarize the logs',
      userId,
      messageId: streamId,
      chatId,
      workspaceId,
    }
    await db.insert(copilotRuns).values({
      id: generateId(),
      executionId: generateId(),
      chatId,
      userId,
      workspaceId,
      streamId,
      requestContext: {
        requestId: generateId(),
        controllerToken: `dead\n${generateId()}`,
        recovery: {
          kind: 'interactive_stream',
          request,
          goRoute: '/api/mothership',
          clientToolPickupExpected: false,
        },
      },
    })
    await db
      .update(copilotChats)
      .set({ conversationId: streamId })
      .where(eq(copilotChats.id, chatId))
    const persisted = await appendEvents(
      [1, 2, 3, 4].map((seq) =>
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
    expect(persisted).toEqual({ persisted: true })
    await getRedisClient().zremrangebyrank(`mothership_stream:${streamId}:events`, 0, 1)
    worker.runs.length = 0
    worker.script = []
    return streamId
  }

  const resume = async (streamId: string, query: string) =>
    streamGET(
      new NextRequest(
        `http://localhost:3000/api/mothership/chat/stream?streamId=${streamId}&${query}`
      ),
      { params: Promise.resolve({}) }
    )

  describe('when a byte trim has removed the head of an unfinished turn', () => {
    afterAll(async () => {
      await db.update(copilotChats).set({ conversationId: null }).where(eq(copilotChats.id, chatId))
      await getRedisClient().del(chatStreamLockKey(chatId))
    })

    it.each(['after=4', 'after=0'])(
      'recovers from an empty context, not the tail, and shows the full turn from the log (%s)',
      async (query) => {
        const streamId = await trimmedRecoverableStream()
        worker.hooks.replay = {
          status: 200,
          frames: [
            {
              v: 1,
              type: 'text',
              seq: 1,
              ts: new Date().toISOString(),
              stream: { streamId, chatId },
              payload: {
                channel: 'assistant',
                text: 'part 1 part 2 part 3 part 4 ',
                textOffset: 0,
              },
            },
            {
              v: 1,
              type: 'run',
              seq: 2,
              ts: new Date().toISOString(),
              stream: { streamId, chatId },
              payload: { kind: 'replay_end', reason: 'stalled', textLength: 28 },
            },
          ],
        }
        try {
          const frames = dataFrames(await (await resume(streamId, query)).text())

          expect(frames.map((frame) => frame.type)).toEqual(['text'])
          expect(frames[0].payload.text).toBe('part 1 part 2 part 3 part 4 ')
          expect(worker.runs.map((run) => run.recoveredEvents)).toEqual([[]])
        } finally {
          worker.hooks.replay = { status: 404, frames: [] }
        }
      }
    )

    it('serves a batch reconnect no tail events', async () => {
      const streamId = await trimmedRecoverableStream()

      const batch = await (await resume(streamId, 'after=0&batch=true')).json()

      expect(batch.events).toEqual([])
      expect(worker.runs.map((run) => run.recoveredEvents)).toEqual([[]])
    })

    const loadChat = () =>
      mothershipChatGET(new NextRequest(`http://localhost:3000/api/mothership/chats/${chatId}`), {
        params: Promise.resolve({ chatId }),
      })

    /** Serves the chat as a workflow Copilot panel chat for the length of one read. */
    async function loadAsWorkflowCopilotChat() {
      const workflowId = generateId()
      const now = new Date()
      await db.insert(workflow).values({
        id: workflowId,
        userId,
        workspaceId,
        name: 'Copilot panel workflow',
        lastSynced: now,
        createdAt: now,
        updatedAt: now,
      })
      await db
        .update(copilotChats)
        .set({ type: 'copilot', workflowId })
        .where(eq(copilotChats.id, chatId))
      try {
        return await loadChat()
      } finally {
        await db
          .update(copilotChats)
          .set({ type: 'mothership', workflowId: null })
          .where(eq(copilotChats.id, chatId))
        await db.delete(workflow).where(eq(workflow.id, workflowId))
      }
    }

    it.each([
      ['mothership chat', loadChat],
      ['workflow copilot chat', loadAsWorkflowCopilotChat],
    ])('leaves the %s snapshot to the resume route', async (_label, load) => {
      const streamId = await trimmedRecoverableStream()

      const response = await load()
      expect(response.status).toBe(200)
      const body = await response.json()

      expect(body.success).toBe(true)
      expect(body.chat.mode).toBe('agent')
      expect(body.chat.streamSnapshot).toBeUndefined()
      expect(JSON.stringify(body.chat.messages)).not.toContain('part 3')
      expect(await storedMembers(streamId)).toHaveLength(2)
    })
  })

  it("leaves its successor's stream untouched when the lease is lost while ending a refused turn", async () => {
    const successorToken = `successor\n${generateId()}`
    worker.hooks.onAbort = async () => {
      await getRedisClient().set(chatStreamLockKey(chatId), successorToken, 'EX', 60)
    }
    try {
      const { streamId, frames } = await runTurn(
        [toolCall('call-refused', 'cli_blocks_get', { command: `blocks get ${'b'.repeat(1024)}` })],
        async (streamId) => {
          const { maxOwnerBytes } = getRedisBudgetLimits('copilot_stream')
          const [ownerBudgetKey] = getRedisBudgetKeys({ kind: 'copilot_stream', id: streamId })
          await getRedisClient().set(ownerBudgetKey, String(maxOwnerBytes - 512), 'EX', 3600)
        }
      )

      expect(frames.map((frame) => frame.type)).toEqual(['session', 'error', 'complete'])
      expect(await getRedisClient().ttl(`mothership_stream:${streamId}:events`)).toBeGreaterThan(
        300
      )
      expect(await getRedisClient().get(chatStreamLockKey(chatId))).toBe(successorToken)
    } finally {
      worker.hooks.onAbort = undefined
      await getRedisClient().del(chatStreamLockKey(chatId))
    }
  })

  async function pausedRun(controllerToken: string) {
    const streamId = generateId()
    const runId = generateId()
    await db.insert(copilotRuns).values({
      id: runId,
      executionId: generateId(),
      chatId,
      userId,
      workspaceId,
      streamId,
      status: 'paused_waiting_for_tool',
      requestContext: { requestId: generateId(), controllerToken },
    })
    return { streamId, runId }
  }

  async function finalizeAsError(publisher: StreamWriter, runId: string) {
    return finalizeStream(
      {
        success: false,
        error: 'The agent service is temporarily unavailable. Please try again.',
        content: '',
        contentBlocks: [],
        toolCalls: [],
      },
      publisher,
      runId,
      'error',
      generateId()
    )
  }

  it('marks its run terminal even when the final events cannot be published', async () => {
    const controllerToken = `owner\n${generateId()}`
    const { streamId, runId } = await pausedRun(controllerToken)
    const lease = { key: chatStreamLockKey(generateId()), value: controllerToken }
    await getRedisClient().set(lease.key, lease.value, 'EX', 60)
    /** A corrupt buffer key makes every append fail while the lease is still held. */
    await getRedisClient().set(`mothership_stream:${streamId}:events`, 'not a sorted set', 'EX', 60)
    const publisher = new StreamWriter({ streamId, requestId: generateId(), lease })

    const failure = await finalizeAsError(publisher, runId).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toBeInstanceOf(StreamControllerSupersededError)
    const [stored] = await db.select().from(copilotRuns).where(eq(copilotRuns.id, runId))
    expect(stored.status).toBe('error')
    await getRedisClient().del(lease.key)
  })

  it('leaves its run for a successor when it lost the lease while publishing', async () => {
    const controllerToken = `stale\n${generateId()}`
    const { streamId, runId } = await pausedRun(controllerToken)
    const lease = { key: chatStreamLockKey(generateId()), value: controllerToken }
    const publisher = new StreamWriter({ streamId, requestId: generateId(), lease })

    await expect(finalizeAsError(publisher, runId)).rejects.toBeInstanceOf(
      StreamControllerSupersededError
    )

    const [stored] = await db.select().from(copilotRuns).where(eq(copilotRuns.id, runId))
    expect(stored.status).toBe('paused_waiting_for_tool')
  })

  it('does not settle a run another controller has claimed', async () => {
    const streamId = generateId()
    const runId = generateId()
    await db.insert(copilotRuns).values({
      id: runId,
      executionId: generateId(),
      chatId,
      userId,
      workspaceId,
      streamId,
      status: 'paused_waiting_for_tool',
      requestContext: { requestId: generateId(), controllerToken: `successor\n${generateId()}` },
    })
    const lease = { key: chatStreamLockKey(generateId()), value: `stale\n${generateId()}` }
    const publisher = new StreamWriter({ streamId, requestId: generateId(), lease })

    await expect(
      finalizeStream(
        { success: false, error: 'failed', content: '', contentBlocks: [], toolCalls: [] },
        publisher,
        runId,
        'error',
        generateId()
      )
    ).rejects.toBeInstanceOf(StreamControllerSupersededError)

    const [stored] = await db.select().from(copilotRuns).where(eq(copilotRuns.id, runId))
    expect(stored.status).toBe('paused_waiting_for_tool')
  })
})
