/**
 * A tool call reaching a chat's workbench after an earlier command could not be stopped, against
 * real PostgreSQL (the durable command receipts and execution leases) and Redis (the session
 * lock). Only the sandbox provider, an external API, is a stand-in.
 */
import { db } from '@sim/db'
import { copilotAsyncToolCalls, copilotChats, copilotRuns, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  remoteSandboxProviderMock,
  remoteSandboxProviderMockFns,
} from '@sim/testing/mocks/remote-sandbox-provider.mock'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/execution/remote-sandbox/provider', () => remoteSandboxProviderMock)

import { closeRedisConnection, getRedisClient } from '@/lib/core/config/redis'
import { prepareSandboxSessionAccess } from '@/lib/execution/remote-sandbox/observer'
import { SIM_TOOL_EXECUTION_VERSION } from '@/lib/mothership/async-runs/lifecycle'
import {
  claimToolExecution,
  recordSimSandboxProcess,
  upsertAsyncToolCall,
} from '@/lib/mothership/async-runs/repository'
import { withToolExecutionLifetime } from '@/lib/mothership/request/tools/execution-lifetime'
import { chatSandboxSessionKey } from '@/lib/mothership/tools/sandbox-session-key'

const LOCKED_OUT = /Earlier tool work has not finished shutting down/
const userId = generateId()
const workspaceId = generateId()
const chatIds: string[] = []

const provider = {
  id: 'e2b',
  stopSessionProcess: vi.fn(),
  terminateSessionSandbox: vi.fn(),
}

/** A chat whose current run has one call, `toolCallId`, ready to claim. */
async function chatWithRun() {
  const chatId = generateId()
  chatIds.push(chatId)
  const runId = generateId()
  await db
    .insert(copilotChats)
    .values({ id: chatId, userId, workspaceId, type: 'mothership', conversationId: generateId() })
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
  const toolCallId = await addCall(runId)
  return { chatId, runId, toolCallId, sessionKey: chatSandboxSessionKey(chatId) }
}

async function addCall(runId: string): Promise<string> {
  const toolCallId = generateId()
  await upsertAsyncToolCall({ runId, toolCallId, toolName: 'run_code', args: {} })
  return toolCallId
}

/** A call whose controller died after starting a command, so the call awaits its re-run. */
async function callWithStuckCommand(runId: string, toolCallId: string, sessionKey: string) {
  const deadOwner = { toolCallId, runId, userId, ownerToken: 'dead-controller' }
  expect(await claimToolExecution(deadOwner)).toMatchObject({ outcome: 'claimed' })
  await recordSimSandboxProcess({
    ...deadOwner,
    process: { id: 'stuck-command', sandboxId: 'sandbox-1', sessionKey, providerId: 'e2b' },
  })
  await db
    .update(copilotAsyncToolCalls)
    .set({ executionLeaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
    .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
}

async function receiptSettled(toolCallId: string, processId: string): Promise<boolean> {
  const [row] = await db
    .select({ processes: copilotAsyncToolCalls.sandboxProcesses })
    .from(copilotAsyncToolCalls)
    .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
  return row.processes[processId]?.settled === true
}

/** Runs the call, reaching the workbench once, or twice with `between` run in between. */
async function accessWorkbench(
  { runId, toolCallId, sessionKey }: { runId: string; toolCallId: string; sessionKey: string },
  between?: () => Promise<void>
): Promise<void> {
  await withToolExecutionLifetime(toolCallId, async (lifetime) => {
    expect(await lifetime.claim(runId, userId)).toMatchObject({ outcome: 'claimed' })
    await prepareSandboxSessionAccess(sessionKey, AbortSignal.timeout(20_000))
    if (!between) return
    await between()
    await prepareSandboxSessionAccess(sessionKey, AbortSignal.timeout(20_000))
  })
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Sandbox recovery fixture',
    email: `${userId}@sandbox-recovery.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Sandbox recovery fixture',
    ownerId: userId,
    billedAccountUserId: userId,
  })
})

afterAll(async () => {
  for (const chatId of chatIds) await db.delete(copilotChats).where(eq(copilotChats.id, chatId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, userId))
  await closeRedisConnection()
})

beforeEach(() => {
  provider.stopSessionProcess.mockReset()
  provider.stopSessionProcess.mockRejectedValue(new Error('Sandbox command exit is unconfirmed'))
  provider.terminateSessionSandbox.mockReset()
  provider.terminateSessionSandbox.mockResolvedValue(undefined)
  remoteSandboxProviderMockFns.mockResolveProvider.mockReturnValue(provider)
  remoteSandboxProviderMockFns.mockGetSandboxProvider.mockImplementation((id: string) =>
    id === 'e2b' ? provider : undefined
  )
})

describe('a workbench command that cannot be stopped', () => {
  it('deletes its sandbox under the session lock and admits the call', async () => {
    const chat = await chatWithRun()
    await callWithStuckCommand(chat.runId, chat.toolCallId, chat.sessionKey)
    let lockHeld: string | null = null
    provider.terminateSessionSandbox.mockImplementation(async () => {
      lockHeld = await getRedisClient().get(`sandbox-session:${chat.sessionKey}`)
    })

    await accessWorkbench(chat)

    expect(provider.terminateSessionSandbox).toHaveBeenCalledExactlyOnceWith(
      { sandboxId: 'sandbox-1', sessionKey: chat.sessionKey },
      expect.any(AbortSignal)
    )
    expect(lockHeld).not.toBeNull()
    expect(await receiptSettled(chat.toolCallId, 'stuck-command')).toBe(true)
  })

  it('keeps the sandbox, and refuses the call, while another call in the chat may be using it', async () => {
    const chat = await chatWithRun()
    await callWithStuckCommand(chat.runId, chat.toolCallId, chat.sessionKey)
    const sibling = await addCall(chat.runId)
    expect(
      await claimToolExecution({ toolCallId: sibling, runId: chat.runId, userId, ownerToken: 'x' })
    ).toMatchObject({ outcome: 'claimed' })

    await expect(accessWorkbench(chat)).rejects.toThrow(LOCKED_OUT)

    expect(provider.terminateSessionSandbox).not.toHaveBeenCalled()
    expect(await receiptSettled(chat.toolCallId, 'stuck-command')).toBe(false)
  })

  it('never deletes the workbench this call is already using', async () => {
    const chat = await chatWithRun()
    const sibling = await addCall(chat.runId)

    await expect(
      accessWorkbench(chat, async () => {
        // A sibling revoked mid-command leaves a command for this call's next access to stop.
        const siblingOwner = { toolCallId: sibling, runId: chat.runId, userId, ownerToken: 's' }
        expect(await claimToolExecution(siblingOwner)).toMatchObject({ outcome: 'claimed' })
        await recordSimSandboxProcess({
          ...siblingOwner,
          process: {
            id: 'sibling-command',
            sandboxId: 'sandbox-1',
            sessionKey: chat.sessionKey,
            providerId: 'e2b',
          },
        })
        await db
          .update(copilotAsyncToolCalls)
          .set({ executionRevokedAt: new Date() })
          .where(eq(copilotAsyncToolCalls.toolCallId, sibling))
      })
    ).rejects.toThrow(LOCKED_OUT)

    expect(provider.stopSessionProcess).toHaveBeenCalledOnce()
    expect(provider.terminateSessionSandbox).not.toHaveBeenCalled()
  })

  it('leaves the receipt open when the provider cannot confirm the deletion', async () => {
    const chat = await chatWithRun()
    await callWithStuckCommand(chat.runId, chat.toolCallId, chat.sessionKey)
    provider.terminateSessionSandbox.mockRejectedValue(new Error('Sandbox delete timed out'))

    await expect(accessWorkbench(chat)).rejects.toThrow(LOCKED_OUT)

    expect(await receiptSettled(chat.toolCallId, 'stuck-command')).toBe(false)
  })
})
