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

import { sleep } from '@sim/utils/helpers'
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
  until,
  useBoundTurnFixture,
  userId,
} from '@/lib/desktop/executor/bound-turn.test-helpers'
import { DesktopCallRevokedError } from '@/lib/desktop/executor/errors'
import { revokeExpiredSimToolExecutions } from '@/lib/mothership/async-runs/repository'
import { waitForClientToolCompletion } from '@/lib/mothership/request/tools/client'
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
    'keeps a renewed call running, and fails one whose lease lapsed as outcome unknown',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      await desktop.pull()

      const { toolCallId, answer, context } = await agentCalls(run, 'terminal', {
        operation: 'run',
        args: { command: 'bun run build' },
      })
      await offered(toolCallId)
      const { executionToken } = await desktop.claim(toolCallId)
      await lapse(toolCallId, 'pickup')
      await sleep(POLL_SETTLES_MS)
      await desktop.renew(toolCallId, executionToken)
      expect((await storedCall(toolCallId)).status).toBe('running')

      await lapse(toolCallId, 'lease')
      /** A Sim tool waiting on the same run sweeps its expired executions; this one is not its. */
      await revokeExpiredSimToolExecutions({ runId: run.runId, userId, toolCallId: 'waiting-call' })
      expect((await storedCall(toolCallId)).status).toBe('running')
      await answer
      const late = await desktop.complete(toolCallId, executionToken, { output: 'built' })

      expect(resultOf(context, toolCallId)).toMatchObject({
        success: false,
        output: { outcomeUnknown: true, doNotRetry: true },
      })
      await until(
        async () => [...desktop.rings],
        (rings) => rings.includes('cancel')
      )
      expect(late).toEqual({ outcome: 'superseded', status: 'failed' })
      await expect(desktop.renew(toolCallId, executionToken)).rejects.toBeInstanceOf(
        DesktopCallRevokedError
      )
    },
    TURN_WAIT_MS
  )

  it(
    'settles a call whose waiter died from the stale-execution cron, sealed for the resumed run',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      await desktop.pull()

      const runLoop = new AbortController()
      const unclaimed = await agentCalls(
        run,
        'browser_click',
        { ref: 'e1' },
        {
          abortSignal: runLoop.signal,
        }
      )
      const running = await agentCalls(
        run,
        'terminal',
        { operation: 'run', args: { command: 'make' } },
        { abortSignal: runLoop.signal }
      )
      await offered(unclaimed.toolCallId)
      await offered(running.toolCallId)
      await desktop.claim(running.toolCallId)
      runLoop.abort()
      await Promise.all([unclaimed.answer, running.answer])
      expect((await storedCall(unclaimed.toolCallId)).status).toBe('pending')
      expect((await storedCall(running.toolCallId)).status).toBe('running')

      await lapse(unclaimed.toolCallId, 'pickup', 120_000)
      await lapse(running.toolCallId, 'lease', 120_000)
      const swept = await runCleanupStaleExecutions()

      expect(swept.chatRuns.abandonedDesktopCallsSettled).toBeGreaterThanOrEqual(2)
      /** The resumed run waits again with the turn's restored secret registry. */
      const resumed = (call: typeof unclaimed) =>
        waitForClientToolCompletion({
          toolCallId: call.toolCallId,
          runId: run.runId,
          userId,
          timeoutMs: 5_000,
          registry: call.registry,
        })
      expect(await resumed(unclaimed)).toMatchObject({
        status: 'error',
        data: { notStarted: true, reason: 'not_responding' },
      })
      expect(await resumed(running)).toMatchObject({
        status: 'error',
        data: { outcomeUnknown: true, doNotRetry: true },
      })
    },
    TURN_WAIT_MS
  )
})
