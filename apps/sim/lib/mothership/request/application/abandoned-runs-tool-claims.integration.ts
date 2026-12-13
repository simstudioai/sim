/** How a takeover treats the interrupted tool call: attempts, deadlines, workflow pickup, and scan windows. */
import { authMock } from '@sim/testing/mocks/auth.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { afterAll, describe, expect, it, vi } from 'vitest'

const { inheritedEnv, worker } = await vi.hoisted(async () => {
  const { createServer } = await import('node:http')
  const worker = {
    requests: [] as Array<{ path: string; body: Record<string, unknown> }>,
    /** SSE frames per worker path, per stream: other suites' runs never get this worker's reply. */
    replies: new Map<string, Record<string, unknown[]>>(),
  }
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    const streamId = String(body.messageId ?? body.streamId ?? '')
    const path = request.url ?? ''
    if (path === '/api/streams/explicit-abort') {
      worker.requests.push({ path, body })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ settled: true }))
      return
    }
    const frames = worker.replies.get(streamId)?.[path]
    if (!frames) {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'Run not found' }))
      return
    }
    worker.requests.push({ path, body })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const frame of frames) response.write(`data: ${JSON.stringify(frame)}\n\n`)
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const inheritedEnv = {
    SIM_AGENT_API_URL: process.env.SIM_AGENT_API_URL,
  }
  process.env.SIM_AGENT_API_URL = `http://127.0.0.1:${port}`
  return { inheritedEnv, worker: Object.assign(worker, { server }) }
})

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/core/config/env-flags', () => envFlagsMock)
vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
/**
 * Recovery's own workspace re-check runs only after authorization passed; `beforeRecheck` lets
 * a test change real access at exactly that point.
 */
const { workspacePermission } = vi.hoisted(() => ({
  workspacePermission: {
    rechecks: 0,
    beforeRecheck: undefined as (() => Promise<void>) | undefined,
  },
}))
vi.mock('@/lib/workspaces/permissions/utils', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/workspaces/permissions/utils')>()
  return {
    ...original,
    getUserEntityPermissions: async (
      ...args: Parameters<typeof original.getUserEntityPermissions>
    ) => {
      workspacePermission.rechecks++
      await workspacePermission.beforeRecheck?.()
      return original.getUserEntityPermissions(...args)
    },
  }
})

import { db } from '@sim/db'
import { copilotAsyncToolCalls, copilotRuns } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { getRedisClient } from '@/lib/core/config/redis'
import {
  DEADLINE_SIM_TOOL_MESSAGE,
  EXHAUSTED_SIM_TOOL_MESSAGE,
  SIM_TOOL_EXECUTION_MAX_ATTEMPTS,
} from '@/lib/mothership/async-runs/execution-lease'
import { findAbandonedRecoverableRuns } from '@/lib/mothership/async-runs/orphaned-runs'
import {
  claimToolExecution,
  claimWorkflowToolExecution,
  prepareWorkbenchAccess,
  recordSimSandboxProcess,
  revokeExhaustedSimToolExecutions,
} from '@/lib/mothership/async-runs/repository'
import { takeOverAbandonedRuns } from '@/lib/mothership/request/application/abandoned-runs'
import {
  expectResumedSuccess,
  registerTakeoverFixture,
  resumedResult,
  runAbandonedMidTool,
  storedTool,
  userId,
  waitForTerminal,
} from '@/lib/mothership/request/application/abandoned-runs.test-helpers'
import { chatStreamLockKey } from '@/lib/mothership/request/session/controller-lease'
import { chatSandboxSessionKey } from '@/lib/mothership/tools/sandbox-session-key'

/** Runs whether or not the suite does, so a skipped suite never leaks the worker or env. */
afterAll(async () => {
  await new Promise<void>((resolve) => worker.server.close(() => resolve()))
  for (const [key, value] of Object.entries(inheritedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('taking over a run whose controller died', () => {
  registerTakeoverFixture({ worker, workspacePermission })

  it('fails a tool that already died with its executor every time it may run', async () => {
    const { streamId, runId, toolCallId } = await runAbandonedMidTool({
      attempts: SIM_TOOL_EXECUTION_MAX_ATTEMPTS,
    })

    await takeOverAbandonedRuns()

    expect(await waitForTerminal(runId)).toBe('complete')
    const result = resumedResult(streamId)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result)).toContain(EXHAUSTED_SIM_TOOL_MESSAGE)
    const tool = await storedTool(toolCallId)
    expect(tool.status).toBe('failed')
    expect(tool.attempts).toBe(SIM_TOOL_EXECUTION_MAX_ATTEMPTS)
  })

  it('fails an interrupted tool whose deadline leaves too little time to run it again', async () => {
    const { streamId, runId, toolCallId } = await runAbandonedMidTool({ deadlineInSeconds: 30 })

    await takeOverAbandonedRuns()

    expect(await waitForTerminal(runId)).toBe('complete')
    const result = resumedResult(streamId)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result)).toContain(DEADLINE_SIM_TOOL_MESSAGE)
    expect(await storedTool(toolCallId)).toMatchObject({ status: 'failed', attempts: 1 })
  })

  it('runs an interrupted tool again within what remains of its first deadline', async () => {
    const { streamId, runId, toolCallId } = await runAbandonedMidTool({ deadlineInSeconds: 600 })
    const recorded = (await storedTool(toolCallId)).deadlineAt

    await takeOverAbandonedRuns()

    expect(await waitForTerminal(runId)).toBe('complete')
    expectResumedSuccess(streamId)
    expect(await storedTool(toolCallId)).toMatchObject({ attempts: 2, deadlineAt: recorded })
  })

  /**
   * A workflow tool reaches the Sim executor through the browser-or-server pickup race; the
   * dead controller's server run left it claimed, so only the server may pick it up again.
   */
  it('lets only the server pick up an interrupted workflow run again', async () => {
    const { runId, toolCallId } = await runAbandonedMidTool({ toolName: 'run_workflow' })
    try {
      expect(await claimWorkflowToolExecution(toolCallId, generateId(), 'client')).toBeNull()
      expect(await claimWorkflowToolExecution(toolCallId, generateId(), 'sim')).not.toBeNull()
      expect(
        await claimToolExecution({ toolCallId, runId, userId, ownerToken: 'successor' })
      ).toMatchObject({ outcome: 'claimed' })
      expect(await storedTool(toolCallId)).toMatchObject({ attempts: 2, ownerToken: 'successor' })
    } finally {
      await db.update(copilotRuns).set({ status: 'cancelled' }).where(eq(copilotRuns.id, runId))
    }
  })

  it.each([
    [30, false],
    [600, true],
  ])(
    'a browser claims a workflow call with %is of its deadline left: %s',
    async (seconds, claimable) => {
      const { runId, toolCallId } = await runAbandonedMidTool({ toolName: 'run_workflow' })
      /** Offered to a browser and not yet picked up, with `seconds` of its deadline left. */
      await db
        .update(copilotAsyncToolCalls)
        .set({
          claimedBy: null,
          executionStartedAt: null,
          executionOwnerToken: null,
          executionDeadlineAt: sql`clock_timestamp() + ${seconds} * interval '1 second'`,
        })
        .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
      try {
        const claim = await claimWorkflowToolExecution(toolCallId, generateId(), 'client')
        expect(claim !== null).toBe(claimable)
      } finally {
        await db.update(copilotRuns).set({ status: 'cancelled' }).where(eq(copilotRuns.id, runId))
      }
    }
  )

  it('fails an exhausted workflow run before a takeover offers it to anyone', async () => {
    const { runId, toolCallId } = await runAbandonedMidTool({
      toolName: 'run_workflow',
      attempts: SIM_TOOL_EXECUTION_MAX_ATTEMPTS,
    })
    try {
      expect(await claimWorkflowToolExecution(toolCallId, generateId(), 'sim')).toBeNull()
      await revokeExhaustedSimToolExecutions(runId)
      expect(await storedTool(toolCallId)).toMatchObject({
        status: 'failed',
        error: EXHAUSTED_SIM_TOOL_MESSAGE,
      })
    } finally {
      await db.update(copilotRuns).set({ status: 'cancelled' }).where(eq(copilotRuns.id, runId))
    }
  })

  it('reaches an abandoned run behind live ones, examining a bounded window per scan', async () => {
    /** The lowest ids, so the scan meets the two live runs before the abandoned one. */
    const ids = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000000${n}`)
    const live = [
      await runAbandonedMidTool({ runId: ids[0] }),
      await runAbandonedMidTool({ runId: ids[1] }),
    ]
    const abandoned = await runAbandonedMidTool({ runId: ids[2] })
    for (const run of live) {
      await getRedisClient().set(chatStreamLockKey(run.chatId), `${run.streamId}\nlive`, 'EX', 60)
    }
    try {
      const bound = { pageSize: 2, maxExamined: 2 }
      expect(await findAbandonedRecoverableRuns(1, bound)).toEqual([])
      expect((await findAbandonedRecoverableRuns(1, bound)).map((run) => run.id)).toEqual([
        abandoned.runId,
      ])
    } finally {
      for (const run of [...live, abandoned]) {
        await getRedisClient().del(chatStreamLockKey(run.chatId))
        await db
          .update(copilotRuns)
          .set({ status: 'cancelled' })
          .where(eq(copilotRuns.id, run.runId))
      }
    }
  })

  it("hands a re-run the earlier attempt's workbench commands to stop first", async () => {
    const { chatId, runId, toolCallId } = await runAbandonedMidTool({ leaseLive: true })
    const sessionKey = chatSandboxSessionKey(chatId)
    try {
      await recordSimSandboxProcess({
        toolCallId,
        runId,
        userId,
        ownerToken: 'dead-controller',
        process: { id: 'earlier-command', sandboxId: 'sandbox-1', sessionKey },
      })
      await db
        .update(copilotAsyncToolCalls)
        .set({ executionLeaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
        .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
      const successor = { toolCallId, runId, userId, ownerToken: 'successor' }
      expect(await claimToolExecution(successor)).toMatchObject({ outcome: 'claimed' })
      await recordSimSandboxProcess({
        ...successor,
        process: { id: 'own-command', sandboxId: 'sandbox-1', sessionKey },
      })

      const state = await prepareWorkbenchAccess({ ...successor, sessionKey })

      expect(state.processes.map((process) => process.id)).toEqual(['earlier-command'])
    } finally {
      await db.update(copilotRuns).set({ status: 'cancelled' }).where(eq(copilotRuns.id, runId))
    }
  })
})
