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
    'fails an offered call as not started once its pickup window closes unclaimed',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      await desktop.pull()

      const { toolCallId, answer, context } = await agentCalls(run, 'browser_click', { ref: 'e1' })
      await offered(toolCallId)
      expect((await storedCall(toolCallId)).status).toBe('pending')
      await lapse(toolCallId, 'pickup')
      /** Before the wait's next check settles it, the closed window already refuses the device. */
      expect((await desktop.pull()).items).toEqual([])
      await expect(desktop.claim(toolCallId)).rejects.toThrow('no longer waiting')
      await answer

      expect(resultOf(context, toolCallId)).toMatchObject({
        success: false,
        output: { notStarted: true, reason: 'not_responding' },
      })
    },
    TURN_WAIT_MS
  )

  it(
    'never fails an awake device’s call early because its presence write was lost',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      const redis = getRedisClient()
      const writes = vi.spyOn(redis, 'set').mockRejectedValue(new Error('Redis unavailable'))
      try {
        /** The pull succeeds, but its presence write fails: the key reads as absent. */
        await desktop.pull()
      } finally {
        writes.mockRestore()
      }

      const { toolCallId, answer, context } = await agentCalls(run, 'browser_click', { ref: 'e1' })
      await offered(toolCallId)
      await sleep(POLL_SETTLES_MS)
      expect((await storedCall(toolCallId)).status).toBe('pending')
      const { executionToken } = await desktop.claim(toolCallId)
      await desktop.complete(toolCallId, executionToken, { clicked: true })
      await answer

      expect(resultOf(context, toolCallId)).toMatchObject({ success: true })
    },
    TURN_WAIT_MS
  )
})
