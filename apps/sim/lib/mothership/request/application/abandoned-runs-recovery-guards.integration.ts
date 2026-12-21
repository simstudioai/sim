/** What stops or narrows a takeover: shutdown, kill switch, access lost mid-recovery, and organization runs. */
import { authMock } from '@sim/testing/mocks/auth.mock'
import { envFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { featureFlagsMock, featureFlagsMockFns } from '@sim/testing/mocks/feature-flags.mock'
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
import {
  copilotAsyncToolCalls,
  copilotChats,
  copilotRuns,
  member,
  permissions,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import { getRedisClient } from '@/lib/core/config/redis'
import { REVOKED_RUN_ERROR } from '@/lib/mothership/async-runs/orphaned-runs'
import {
  claimToolExecution,
  claimWorkflowToolExecution,
  prepareWorkbenchAccess,
  recordSimSandboxProcess,
  revokeExpiredSimToolExecutions,
  upsertAsyncToolCall,
} from '@/lib/mothership/async-runs/repository'
import { createTrustedCopilotPrincipal } from '@/lib/mothership/auth/application-delegation'
import { takeOverAbandonedRuns } from '@/lib/mothership/request/application/abandoned-runs'
import {
  chatIds,
  frameFor,
  organizationId,
  registerTakeoverFixture,
  requestsFor,
  runAbandonedMidTool,
  storedRun,
  storedTool,
  TOOL_NAME,
  userId,
  waitForTerminal,
  workspaceId,
} from '@/lib/mothership/request/application/abandoned-runs.test-helpers'
import {
  RUN_TAKEOVER_AUDIENCE,
  takeOverStreamRun,
} from '@/lib/mothership/request/application/recover-stream'
import { chatStreamLockKey } from '@/lib/mothership/request/session/controller-lease'
import {
  createProviderToolCallIdentity,
  scopeProviderToolCallId,
} from '@/lib/mothership/request/worker/tool-call-identity'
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

  it('claims no run once its caller is shutting down', async () => {
    const { chatId, streamId, runId, toolCallId } = await runAbandonedMidTool()
    const before = await storedRun(runId)
    const shutdown = new AbortController()
    shutdown.abort()
    const principal = createTrustedCopilotPrincipal(
      { userIsActing: true, userId, workspaceId, chatId, delegationId: `test:${runId}` },
      { audience: RUN_TAKEOVER_AUDIENCE, ttlMs: 60_000 }
    )
    try {
      await expect(
        takeOverStreamRun.execute({
          principal,
          input: { streamId },
          request: { headers: new Headers(), signal: shutdown.signal },
        })
      ).rejects.toThrow()

      expect(await storedRun(runId)).toEqual(before)
      expect(requestsFor(streamId, '/api/mothership')).toHaveLength(0)
      expect((await storedTool(toolCallId)).attempts).toBe(1)
      expect(await getRedisClient().get(chatStreamLockKey(chatId))).toBeNull()
    } finally {
      await db.update(copilotRuns).set({ status: 'cancelled' }).where(eq(copilotRuns.id, runId))
    }
  })

  it('leaves a run recoverable when its takeover fails for a reason other than access', async () => {
    /** Hosted recovery refuses a run saved without its billing admission. */
    setEnvFlags({ isHosted: true })
    const { streamId, runId } = await runAbandonedMidTool()
    const before = await storedRun(runId)
    try {
      await takeOverAbandonedRuns()

      expect(await storedRun(runId)).toEqual(before)
      expect(requestsFor(streamId, '/api/streams/explicit-abort')).toHaveLength(0)
      expect(requestsFor(streamId, '/api/mothership')).toHaveLength(0)
    } finally {
      await db.update(copilotRuns).set({ status: 'cancelled' }).where(eq(copilotRuns.id, runId))
    }
  })

  it('re-claims a server workflow claim whose claimant died before starting it, once', async () => {
    const chatId = generateId()
    chatIds.push(chatId)
    const runId = generateId()
    const streamId = generateId()
    await db.insert(copilotChats).values({ id: chatId, userId, workspaceId, type: 'mothership' })
    await db.insert(copilotRuns).values({
      id: runId,
      executionId: generateId(),
      chatId,
      userId,
      workspaceId,
      streamId,
      status: 'paused_waiting_for_tool',
      toolExecutionVersion: 2,
    })
    const toolCallId = scopeProviderToolCallId(
      'workflow-call',
      createProviderToolCallIdentity(runId)
    )
    await upsertAsyncToolCall({ runId, toolCallId, toolName: 'run_workflow', args: {} })
    await db
      .update(copilotAsyncToolCalls)
      .set({ status: 'running' })
      .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
    try {
      /** The dead controller's server fallback claimed the call, then died before starting it. */
      expect(await claimWorkflowToolExecution(toolCallId, generateId(), 'sim')).not.toBeNull()

      expect(await claimWorkflowToolExecution(toolCallId, generateId(), 'client')).toBeNull()
      expect(await claimWorkflowToolExecution(toolCallId, generateId(), 'sim')).not.toBeNull()
      const successor = { toolCallId, runId, userId, ownerToken: 'successor' }
      expect(await claimToolExecution(successor)).toMatchObject({ outcome: 'claimed' })
      expect(await claimToolExecution({ ...successor, ownerToken: 'late-claimant' })).toEqual({
        outcome: 'existing',
      })
      expect(await claimWorkflowToolExecution(toolCallId, generateId(), 'sim')).toBeNull()
      expect(await storedTool(toolCallId)).toMatchObject({ attempts: 1, ownerToken: 'successor' })
    } finally {
      await db.update(copilotRuns).set({ status: 'cancelled' }).where(eq(copilotRuns.id, runId))
    }
  })

  it('adopts nothing while the takeover kill switch is on', async () => {
    featureFlagsMockFns.mockIsFeatureEnabled.mockImplementation(
      async (flag) => flag === 'mothership-abandoned-run-takeover-disabled'
    )
    const { streamId, runId, toolCallId } = await runAbandonedMidTool()
    const before = await storedRun(runId)
    try {
      await takeOverAbandonedRuns()

      expect(await storedRun(runId)).toEqual(before)
      expect(requestsFor(streamId, '/api/mothership')).toHaveLength(0)
      expect((await storedTool(toolCallId)).attempts).toBe(1)
    } finally {
      await db.update(copilotRuns).set({ status: 'cancelled' }).where(eq(copilotRuns.id, runId))
    }
  })

  it("spares a call awaiting its re-run when a sibling's wait or workbench access revokes", async () => {
    const {
      chatId,
      runId,
      toolCallId: interrupted,
    } = await runAbandonedMidTool({ leaseLive: true })
    const sessionKey = chatSandboxSessionKey(chatId)
    const sibling = scopeProviderToolCallId('sibling-call', createProviderToolCallIdentity(runId))
    try {
      await recordSimSandboxProcess({
        toolCallId: interrupted,
        runId,
        userId,
        ownerToken: 'dead-controller',
        process: { id: 'interrupted-command', sandboxId: 'sandbox-1', sessionKey },
      })
      await db
        .update(copilotAsyncToolCalls)
        .set({ executionLeaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
        .where(eq(copilotAsyncToolCalls.toolCallId, interrupted))
      await upsertAsyncToolCall({ runId, toolCallId: sibling, toolName: TOOL_NAME, args: {} })
      const siblingOwner = { toolCallId: sibling, runId, userId, ownerToken: 'sibling' }
      expect(await claimToolExecution(siblingOwner)).toMatchObject({ outcome: 'claimed' })

      /** The re-handed sibling runs first: its wait and its workbench access both revoke. */
      await revokeExpiredSimToolExecutions({ runId, userId, toolCallId: sibling })
      const state = await prepareWorkbenchAccess({ ...siblingOwner, sessionKey })

      expect(state.handlersPending).toBe(false)
      expect(state.processes.map((process) => process.id)).toEqual(['interrupted-command'])
      expect((await storedTool(interrupted)).status).toBe('running')
      expect(
        await claimToolExecution({
          toolCallId: interrupted,
          runId,
          userId,
          ownerToken: 'successor',
        })
      ).toMatchObject({ outcome: 'claimed' })
    } finally {
      await db.update(copilotRuns).set({ status: 'cancelled' }).where(eq(copilotRuns.id, runId))
    }
  })

  it('settles the run as revoked when access is lost after authorization passed', async () => {
    const { streamId, runId, toolCallId } = await runAbandonedMidTool()
    /** The user is removed from the workspace after authorization admitted them. */
    workspacePermission.beforeRecheck = async () => {
      await db
        .delete(permissions)
        .where(and(eq(permissions.userId, userId), eq(permissions.entityId, workspaceId)))
    }

    await takeOverAbandonedRuns()

    expect(workspacePermission.rechecks).toBe(1)

    const run = await storedRun(runId)
    expect(run.status).toBe('error')
    expect(run.error).toBe(REVOKED_RUN_ERROR)
    expect(requestsFor(streamId, '/api/mothership')).toHaveLength(0)
    expect(requestsFor(streamId, '/api/streams/explicit-abort')).toHaveLength(1)
    expect((await storedTool(toolCallId)).attempts).toBe(1)
  })

  describe('an organization Assistant run', () => {
    async function runAbandonedInOrganization() {
      const chatId = generateId()
      chatIds.push(chatId)
      const streamId = generateId()
      const runId = generateId()
      const request = {
        message: 'Find the report',
        userId,
        messageId: streamId,
        chatId,
        organizationId,
        mode: 'assistant',
      }
      await db.insert(copilotChats).values({
        id: chatId,
        userId,
        organizationId,
        type: 'mothership',
        conversationId: streamId,
      })
      await db.insert(copilotRuns).values({
        id: runId,
        executionId: generateId(),
        chatId,
        userId,
        organizationId,
        streamId,
        status: 'active',
        toolExecutionVersion: 2,
        updatedAt: new Date(Date.now() - 120_000),
        requestContext: {
          requestId: generateId(),
          controllerToken: `${streamId}\n${generateId()}`,
          recovery: {
            kind: 'interactive_stream',
            request,
            goRoute: '/api/mothership',
            clientToolPickupExpected: false,
          },
        },
      })
      const frame = frameFor(streamId, chatId)
      const text = 'Here is the report.'
      worker.replies.set(streamId, {
        '/api/mothership': [
          frame(1, 'session', { kind: 'start' }),
          frame(2, 'text', { channel: 'assistant', text, textOffset: 0 }),
          frame(3, 'complete', { status: 'complete', textLength: text.length }),
        ],
      })
      return { streamId, runId }
    }

    it('takes over a member’s run as that member', async () => {
      await db.insert(member).values({ id: generateId(), organizationId, userId, role: 'member' })
      const { streamId, runId } = await runAbandonedInOrganization()
      try {
        await takeOverAbandonedRuns()

        expect(await waitForTerminal(runId)).toBe('complete')
        expect(requestsFor(streamId, '/api/mothership')).toHaveLength(1)
      } finally {
        await db
          .delete(member)
          .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
      }
    })

    it('settles a removed member’s run as revoked', async () => {
      const { streamId, runId } = await runAbandonedInOrganization()

      await takeOverAbandonedRuns()

      const run = await storedRun(runId)
      expect(run.status).toBe('error')
      expect(run.error).toBe(REVOKED_RUN_ERROR)
      expect(requestsFor(streamId, '/api/mothership')).toHaveLength(0)
      expect(requestsFor(streamId, '/api/streams/explicit-abort')).toHaveLength(1)
    })
  })
})
