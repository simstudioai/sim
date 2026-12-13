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

import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotAsyncToolCalls, desktopDevices } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { resolveTurnDesktopDevice } from '@/lib/desktop/application/executor'
import {
  agentCalls,
  boundRun,
  offered,
  POLL_SETTLES_MS,
  post,
  releaseSharedConnections,
  resultOf,
  signedInDesktop,
  storedCall,
  TURN_WAIT_MS,
  until,
  useBoundTurnFixture,
  userId,
  workspaceId,
} from '@/lib/desktop/executor/bound-turn.test-helpers'
import { DesktopCallRevokedError } from '@/lib/desktop/executor/errors'
import {
  areStreamToolExecutionsSettled,
  claimToolExecution,
  prepareWorkbenchAccess,
} from '@/lib/mothership/async-runs/repository'
import { abortRun } from '@/lib/mothership/request/application/controls'
import { chatSandboxSessionKey } from '@/lib/mothership/tools/sandbox-session-key'
import { POST as toolPermissionPOST } from '@/app/api/copilot/tool-permission/route'
import { POST as authorizePOST } from '@/app/api/desktop/tool/authorize/route'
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

  it('binds a turn only to an executor registered to this very session', async () => {
    const desktop = await signedInDesktop()
    const viewer = await signedInDesktop({ executor: 0 })
    const otherSession: SessionPrincipal = { ...desktop.principal, sessionId: generateId() }

    expect(await resolveTurnDesktopDevice(desktop.principal, desktop.deviceId)).toBe(
      desktop.deviceId
    )
    expect(await resolveTurnDesktopDevice(otherSession, desktop.deviceId)).toBeNull()
    expect(await resolveTurnDesktopDevice(viewer.principal, viewer.deviceId)).toBeNull()
  })

  it(
    'offers a call to its present desktop, and delivers the result it reports',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      await desktop.pull()

      const { toolCallId, answer, context } = await agentCalls(run, 'browser_snapshot', {})
      await offered(toolCallId)
      await until(
        async () => [...desktop.rings],
        (rings) => rings.includes('call')
      )
      const chatView = await post(authorizePOST, '/api/desktop/tool/authorize', { toolCallId })
      const { executionToken } = await desktop.claim(toolCallId)
      await desktop.complete(toolCallId, executionToken, { text: 'the page' })
      await answer

      expect(chatView.status).toBe(409)
      expect(resultOf(context, toolCallId)).toMatchObject({
        success: true,
        output: { text: 'the page' },
      })
    },
    TURN_WAIT_MS
  )

  it(
    'hands a local read to the executor too, whatever the composer declared about reads',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      await desktop.pull()

      const { toolCallId, answer, context } = await agentCalls(run, 'read_local_file', {
        path: '/Users/me/notes.txt',
      })
      await offered(toolCallId)
      const { executionToken } = await desktop.claim(toolCallId)
      await desktop.complete(toolCallId, executionToken, { text: 'notes' })
      await answer

      expect(resultOf(context, toolCallId)).toMatchObject({
        success: true,
        output: { text: 'notes' },
      })
    },
    TURN_WAIT_MS
  )

  it(
    'fails a call at once as not started when its desktop is offline',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      /** Its last pull was minutes ago, and its presence lapsed long since. */
      await db
        .update(desktopDevices)
        .set({ lastSeenAt: sql`now() - interval '10 minutes'` })
        .where(eq(desktopDevices.id, desktop.deviceId))

      const startedAt = Date.now()
      const { toolCallId, answer, context } = await agentCalls(run, 'terminal', {
        operation: 'run',
        args: { command: 'ls' },
      })
      await answer

      expect(Date.now() - startedAt).toBeLessThan(POLL_SETTLES_MS)
      expect(resultOf(context, toolCallId)).toMatchObject({
        success: false,
        output: { notStarted: true, reason: 'offline' },
      })
      expect((await storedCall(toolCallId)).status).toBe('failed')
      await expect(desktop.claim(toolCallId)).rejects.toThrow('no longer waiting')
    },
    TURN_WAIT_MS
  )

  it(
    'rings the desktop for approval, again on the answer, and offers the call once allowed',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      await desktop.pull()

      const { toolCallId, answer, context } = await agentCalls(
        run,
        'terminal',
        { operation: 'run', args: { command: 'rm -rf build' } },
        { gated: true }
      )
      await until(
        async () => [...desktop.rings],
        (rings) => rings.length > 0
      )
      expect(desktop.rings).toEqual(['approval'])
      expect((await desktop.pull()).items).toMatchObject([
        { kind: 'approval_needed', toolCallId, summary: 'rm -rf build' },
      ])

      const decided = await post(toolPermissionPOST, '/api/copilot/tool-permission', {
        decisions: [{ toolCallId, decision: 'allow' }],
      })
      expect(decided.status).toBe(200)
      await offered(toolCallId)
      await until(
        async () => [...desktop.rings],
        (rings) => rings.length >= 3
      )
      expect(desktop.rings).toEqual(['approval', 'approval', 'call'])
      const { executionToken } = await desktop.claim(toolCallId)
      await desktop.complete(toolCallId, executionToken, { output: 'removed' })
      await answer

      expect(resultOf(context, toolCallId)).toMatchObject({ success: true })
    },
    TURN_WAIT_MS
  )

  it(
    'runs no pickup window while the user decides, and offers the call afresh once allowed',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      await desktop.pull()

      const { toolCallId, answer, context } = await agentCalls(
        run,
        'terminal',
        { operation: 'run', args: { command: 'make release' } },
        { gated: true }
      )
      /** The user takes longer than a pickup window to answer, with a deadline already on the row. */
      await db
        .update(copilotAsyncToolCalls)
        .set({
          createdAt: new Date(Date.now() - 600_000),
          pickupDeadlineAt: sql`now() - interval '5 minutes'`,
        })
        .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
      await runCleanupStaleExecutions()
      expect((await storedCall(toolCallId)).status).toBe('pending')
      expect((await desktop.pull()).items).toMatchObject([{ kind: 'approval_needed', toolCallId }])

      const decided = await post(toolPermissionPOST, '/api/copilot/tool-permission', {
        decisions: [{ toolCallId, decision: 'allow' }],
      })
      expect(decided.status).toBe(200)
      await until(
        () => storedCall(toolCallId),
        (row) => row.pickupDeadlineAt !== null && row.pickupDeadlineAt.getTime() > Date.now()
      )
      const { executionToken } = await desktop.claim(toolCallId)
      await desktop.complete(toolCallId, executionToken, { output: 'released' })
      await answer

      expect(resultOf(context, toolCallId)).toMatchObject({ success: true })
    },
    TURN_WAIT_MS
  )

  it(
    'ends a running call on Stop without the device, and tells the device to cancel it',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      await desktop.pull()

      const { toolCallId, answer, context } = await agentCalls(run, 'terminal', {
        operation: 'run',
        args: { command: 'bun run dev' },
      })
      await offered(toolCallId)
      const { executionToken } = await desktop.claim(toolCallId)
      await abortRun.execute({
        principal: { kind: 'session', userId, sessionId: generateId() },
        input: { streamId: run.streamId, chatId: run.chatId, workspaceId },
      })
      await answer
      /** Stop rings the device to cancel what it runs; it never acknowledges here. */
      await until(
        async () => [...desktop.rings],
        (rings) => rings.includes('cancel')
      )

      expect(resultOf(context, toolCallId)).toMatchObject({
        success: false,
        output: { outcomeUnknown: true },
      })
      expect((await storedCall(toolCallId)).status).toBe('cancelled')
      /**
       * The device never acknowledges (it is asleep, offline or signed out), yet the stopped turn
       * has no Sim execution left running, and the chat's next turn gets its workbench.
       */
      expect(await areStreamToolExecutionsSettled(run.streamId, userId)).toBe(true)
      const nextTurn = await boundRun(desktop, run.chatId)
      const simCallId = generateId()
      await db.insert(copilotAsyncToolCalls).values({
        runId: nextTurn.runId,
        toolCallId: simCallId,
        toolName: 'run_code',
        args: {},
      })
      const owner = {
        toolCallId: simCallId,
        runId: nextTurn.runId,
        userId,
        ownerToken: generateId(),
      }
      expect(await claimToolExecution(owner)).toMatchObject({ outcome: 'claimed' })
      await expect(
        prepareWorkbenchAccess({ ...owner, sessionKey: chatSandboxSessionKey(run.chatId) })
      ).resolves.toMatchObject({ handlersPending: false })

      await expect(desktop.renew(toolCallId, executionToken)).rejects.toBeInstanceOf(
        DesktopCallRevokedError
      )
      expect((await desktop.pull()).items).toEqual([{ kind: 'cancel', toolCallId }])
    },
    TURN_WAIT_MS
  )

  it(
    'keeps the pickup window of a call that was never gated when a decision is posted for it',
    async () => {
      const desktop = await signedInDesktop()
      const run = await boundRun(desktop)
      await desktop.pull()

      const { toolCallId, answer, context } = await agentCalls(run, 'browser_click', { ref: 'e1' })
      const offeredRow = await offered(toolCallId)
      const decided = await post(toolPermissionPOST, '/api/copilot/tool-permission', {
        decisions: [{ toolCallId, decision: 'allow' }],
      })
      expect(decided.status).toBe(200)

      expect((await storedCall(toolCallId)).pickupDeadlineAt).toEqual(offeredRow.pickupDeadlineAt)
      const { executionToken } = await desktop.claim(toolCallId)
      await desktop.complete(toolCallId, executionToken, { clicked: true })
      await answer
      expect(resultOf(context, toolCallId)).toMatchObject({ success: true })
    },
    TURN_WAIT_MS
  )
})
