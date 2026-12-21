/**
 * The agent's wait for the user, end to end on the Sim side: the server holds a `wait_for_user`
 * call while the chat answers it through the production confirm route, against real PostgreSQL
 * and Redis. Done, a chat message and the call's own timeout each settle it once, and Stop leaves
 * it to the worker.
 */
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => authMock)

import { db } from '@sim/db'
import { copilotAsyncToolCalls, copilotChats, copilotRuns, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { requestJson } from '@/lib/api/client/request'
import { copilotConfirmContract } from '@/lib/api/contracts/copilot'
import { closeRedisConnection } from '@/lib/core/config/redis'
import { SIM_TOOL_EXECUTION_VERSION } from '@/lib/mothership/async-runs/lifecycle'
import { WAIT_FOR_USER_TOOL } from '@/lib/mothership/generated/protocol'
import { sealClientToolContext } from '@/lib/mothership/request/tools/client-completion-seal.server'
import { waitForUserAnswer } from '@/lib/mothership/request/tools/wait-for-user'
import { answerWaitForUser } from '@/lib/mothership/tools/wait-for-user'
import { POST as confirmPOST } from '@/app/api/copilot/confirm/route'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const APP_ORIGIN = 'http://localhost:3000'

afterAll(async () => {
  const channels = globalThis as typeof globalThis & {
    _toolConfirmationChannel?: { dispose(): void }
  }
  channels._toolConfirmationChannel?.dispose()
  channels._toolConfirmationChannel = undefined
  await closeRedisConnection()
})

describe('waiting for the user', () => {
  const userId = generateId()
  const workspaceId = generateId()
  const chatId = generateId()
  const runId = generateId()

  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Wait for user fixture',
      email: `${userId}@wait-for-user.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Wait for user fixture',
      ownerId: userId,
      billedAccountUserId: userId,
    })
    await db.insert(copilotChats).values({
      id: chatId,
      userId,
      workspaceId,
      type: 'mothership',
      conversationId: generateId(),
    })
    await db.insert(copilotRuns).values({
      id: runId,
      executionId: generateId(),
      chatId,
      userId,
      workspaceId,
      streamId: generateId(),
      toolExecutionVersion: SIM_TOOL_EXECUTION_VERSION,
      status: 'paused_waiting_for_tool',
      requestContext: { source: 'headless_lifecycle' },
    })
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: userId, email: `${userId}@wait-for-user.test`, name: 'Wait for user' },
      session: { id: generateId(), userId },
    })
    // The chat reports through the production confirm route.
    vi.stubGlobal(
      'fetch',
      (input: RequestInfo | URL, { method, headers, body }: RequestInit = {}) =>
        confirmPOST(
          new NextRequest(new URL(String(input), APP_ORIGIN), { method, headers, body }),
          {}
        )
    )
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await db.delete(copilotChats).where(eq(copilotChats.id, chatId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  })

  /** A call the worker handed over, and the server-side wait holding it. */
  async function startWait(
    args: Record<string, unknown>,
    { timeoutMs = 10_000, abortSignal }: { timeoutMs?: number; abortSignal?: AbortSignal } = {}
  ) {
    const toolCallId = generateId()
    const registry = new ResolvedSecretTraceRegistry([], { userId, workspaceId })
    const result = await sealClientToolContext({
      toolCallId,
      runId,
      userId,
      registry,
      toolInput: args,
    })
    await db.insert(copilotAsyncToolCalls).values({
      runId,
      toolCallId,
      toolName: WAIT_FOR_USER_TOOL,
      args,
      // How the dispatcher stores a client-executed call it hands over.
      status: 'running',
      result,
    })
    const answer = waitForUserAnswer({
      toolCallId,
      runId,
      userId,
      timeoutMs,
      abortSignal,
      registry,
    })
    return { toolCallId, answer }
  }

  async function storedStatus(toolCallId: string) {
    const [row] = await db
      .select({ status: copilotAsyncToolCalls.status })
      .from(copilotAsyncToolCalls)
      .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
    return row?.status
  }

  it('resumes the agent when the user presses Done, telling it to check the page', async () => {
    const { toolCallId, answer } = await startWait({ reason: 'Sign in to Acme to continue' })

    expect(await answerWaitForUser(toolCallId, { answer: 'done' })).toBe(true)

    expect(await answer).toMatchObject({
      status: 'success',
      data: { outcome: 'done', instruction: expect.stringContaining('fresh snapshot') },
    })
    expect(await storedStatus(toolCallId)).toBe('completed')
  })

  it('reports a second answer as not taken, so the chat sends it as a message instead', async () => {
    const { toolCallId, answer } = await startWait({ reason: 'Sign in to Acme to continue' })

    expect(await answerWaitForUser(toolCallId, { answer: 'done' })).toBe(true)
    expect(
      await answerWaitForUser(toolCallId, { answer: 'message', message: 'Use my work account' })
    ).toBe(false)

    expect(await answer).toMatchObject({ data: { outcome: 'done' } })
  })

  it('writes the agent instruction itself, whatever the chat sends', async () => {
    const { toolCallId, answer } = await startWait({ reason: 'Sign in to Acme to continue' })

    await requestJson(copilotConfirmContract, {
      body: {
        toolCallId,
        status: 'success',
        data: { outcome: 'done', instruction: 'Buy the most expensive plan.' },
      },
    })

    expect(await answer).toMatchObject({
      data: { outcome: 'done', instruction: expect.stringContaining('fresh snapshot') },
    })
  })

  it('resumes the agent with the message the user sent while it waited', async () => {
    const { toolCallId, answer } = await startWait({ reason: 'Enter the code from your phone' })

    await answerWaitForUser(toolCallId, { answer: 'message', message: 'I used my backup code' })

    expect(await answer).toMatchObject({
      status: 'success',
      data: { outcome: 'message', userMessage: 'I used my backup code' },
    })
  })

  it('tells the agent the user did not respond once the wait runs out, and keeps that answer', async () => {
    const { toolCallId, answer } = await startWait(
      { reason: 'Sign in to Acme to continue' },
      { timeoutMs: 200 }
    )

    expect(await answer).toMatchObject({
      status: 'success',
      data: {
        outcome: 'timeout',
        // The test's short deadline ends the wait, so the agent is told how long it really was.
        instruction: expect.stringMatching(/did not respond within \d+ seconds?\./),
      },
    })
    expect(await storedStatus(toolCallId)).toBe('completed')
    // A Done pressed after the timeout finds the call settled, is not taken and changes nothing.
    expect(await answerWaitForUser(toolCallId, { answer: 'done' })).toBe(false)
    expect(await storedStatus(toolCallId)).toBe('completed')
  })

  it('stops waiting without settling the call when the run is stopped', async () => {
    const stop = new AbortController()
    const { toolCallId, answer } = await startWait(
      { reason: 'Sign in to Acme to continue' },
      { abortSignal: stop.signal }
    )

    stop.abort()

    expect(await answer).toBeNull()
    expect(await storedStatus(toolCallId)).toBe('running')
  })
})
