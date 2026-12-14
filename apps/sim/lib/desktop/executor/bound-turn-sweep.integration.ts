import { authMock } from '@sim/testing/mocks/auth.mock'
import { afterAll, describe, expect, it, vi } from 'vitest'

const { inheritedEnv, worker } = await vi.hoisted(async () => {
  const { createServer } = await import('node:http')
  /** Stands in for the agent worker, which Stop also tells to end the stream. */
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) {
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ settled: true }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const inheritedEnv = {
    COPILOT_TOOL_PERMISSIONS_ENABLED: process.env.COPILOT_TOOL_PERMISSIONS_ENABLED,
    SIM_AGENT_API_URL: process.env.SIM_AGENT_API_URL,
  }
  /** The permission flag and worker URL read these at import. */
  process.env.COPILOT_TOOL_PERMISSIONS_ENABLED = 'true'
  process.env.SIM_AGENT_API_URL = `http://127.0.0.1:${port}`
  return { inheritedEnv, worker: { server } }
})

vi.mock('@/lib/auth', () => authMock)

import { db } from '@sim/db'
import { copilotAsyncToolCalls, copilotRuns } from '@sim/db/schema'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { getRedisClient } from '@/lib/core/config/redis'
import {
  agentCalls,
  boundRun,
  lapse,
  offered,
  POLL_SETTLES_MS,
  releaseSharedConnections,
  resultOf,
  signedInDesktop,
  storedCall,
  TURN_WAIT_MS,
  useBoundTurnFixture,
} from '@/lib/desktop/executor/bound-turn.test-helpers'
import { runCleanupStaleExecutions } from '@/background/cleanup-stale-executions'

afterAll(async () => {
  await releaseSharedConnections()
  await new Promise<void>((resolve) => worker.server.close(() => resolve()))
  for (const [key, value] of Object.entries(inheritedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe("a turn bound to a desktop's background executor", () => {
  useBoundTurnFixture()

  it(
    'enforces the pickup window when presence cannot be read, without failing a call early',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      const redis = getRedisClient()
      const reads = vi.spyOn(redis, 'exists').mockRejectedValue(new Error('Redis unavailable'))
      try {
        const { toolCallId, answer, context } = await agentCalls(run, 'browser_click', {
          ref: 'e1',
        })
        await offered(toolCallId)
        await sleep(POLL_SETTLES_MS)
        expect((await storedCall(toolCallId)).status).toBe('pending')

        await lapse(toolCallId, 'pickup')
        await answer
        expect(resultOf(context, toolCallId)).toMatchObject({
          success: false,
          output: { notStarted: true, reason: 'not_responding' },
        })
      } finally {
        reads.mockRestore()
      }
    },
    TURN_WAIT_MS
  )

  it(
    'leaves a bound run’s calls the desktop never runs to their own path',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      const longAgo = new Date(Date.now() - 600_000)
      const workflowCall = generateId()
      const simFileRead = generateId()
      await db.insert(copilotAsyncToolCalls).values([
        {
          runId: run.runId,
          toolCallId: workflowCall,
          toolName: 'run_workflow',
          args: {},
          createdAt: longAgo,
        },
        {
          runId: run.runId,
          toolCallId: simFileRead,
          toolName: 'read',
          args: { path: 'workspace/notes.md' },
          createdAt: longAgo,
        },
      ])

      await runCleanupStaleExecutions()

      expect((await storedCall(workflowCall)).status).toBe('pending')
      expect((await storedCall(simFileRead)).status).toBe('pending')
    },
    TURN_WAIT_MS
  )

  it(
    'reaches an abandoned desktop call however many older Sim-file reads the run left pending',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      await db.insert(copilotAsyncToolCalls).values(
        Array.from({ length: 201 }, () => ({
          runId: run.runId,
          toolCallId: generateId(),
          toolName: 'read',
          args: { path: 'workspace/notes.md' },
          createdAt: new Date(Date.now() - 900_000),
        }))
      )
      const abandoned = generateId()
      await db.insert(copilotAsyncToolCalls).values({
        runId: run.runId,
        toolCallId: abandoned,
        toolName: 'browser_click',
        args: { ref: 'e1' },
        createdAt: new Date(Date.now() - 600_000),
      })

      await runCleanupStaleExecutions()

      expect((await storedCall(abandoned)).status).toBe('failed')
    },
    TURN_WAIT_MS
  )

  it(
    'still settles a call that stayed overdue for days, however long the backstop missed it',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      const toolCallId = generateId()
      await db.insert(copilotAsyncToolCalls).values({
        runId: run.runId,
        toolCallId,
        toolName: 'browser_click',
        args: { ref: 'e1' },
        createdAt: new Date(Date.now() - 2 * 24 * 3_600_000),
      })

      await runCleanupStaleExecutions()

      expect((await storedCall(toolCallId)).status).toBe('failed')
    },
    TURN_WAIT_MS
  )

  it(
    'settles a call whose window lapsed recently on a run that started long ago',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      await db
        .update(copilotRuns)
        .set({ startedAt: new Date(Date.now() - 2 * 24 * 3_600_000) })
        .where(eq(copilotRuns.id, run.runId))
      const toolCallId = generateId()
      await db.insert(copilotAsyncToolCalls).values({
        runId: run.runId,
        toolCallId,
        toolName: 'browser_click',
        args: { ref: 'e1' },
        createdAt: new Date(Date.now() - 600_000),
      })

      await runCleanupStaleExecutions()

      expect((await storedCall(toolCallId)).status).toBe('failed')
    },
    TURN_WAIT_MS
  )

  it(
    'settles a call Sim never offered once its pickup window would have closed',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      const toolCallId = generateId()
      await db.insert(copilotAsyncToolCalls).values({
        runId: run.runId,
        toolCallId,
        toolName: 'browser_click',
        args: { ref: 'e1' },
        createdAt: new Date(Date.now() - 600_000),
      })

      await runCleanupStaleExecutions()

      expect(await storedCall(toolCallId)).toMatchObject({ status: 'failed' })
    },
    TURN_WAIT_MS
  )
})
