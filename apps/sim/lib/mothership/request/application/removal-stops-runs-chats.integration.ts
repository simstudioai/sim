/** Deleting a run’s chat, before or while a turn is admitted, stops its run. */

import { authMock } from '@sim/testing/mocks/auth.mock'
import { afterAll, describe, expect, it, vi } from 'vitest'

const { inheritedEnv, worker } = await vi.hoisted(async () => {
  const { createServer } = await import('node:http')
  const worker = {
    stops: [] as string[],
    /** Streams whose Stop the worker cannot take, as during an outage. */
    unreachable: new Set<string>(),
  }
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    const streamId = String(body.messageId ?? '')
    if (request.url !== '/api/streams/explicit-abort' || worker.unreachable.has(streamId)) {
      response.writeHead(503, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'Unavailable' }))
      return
    }
    worker.stops.push(streamId)
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ settled: true }))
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

import { db } from '@sim/db'
import { copilotAsyncToolCalls, copilotChats, copilotRuns, idempotencyKey } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { getRedisClient } from '@/lib/core/config/redis'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { admitChatTurn } from '@/lib/mothership/chat/application/admit-turn'
import { deleteCopilotChat, softDeleteMothershipChat } from '@/lib/mothership/chat/deletion'
import {
  admitHeadlessRun,
  hasStop,
  LIVE,
  lockWaiterBehind,
  pushedStops,
  releaseWorker,
  runControl,
  type SeededRun,
  STOPPED,
  seedChat,
  seedRun,
  seedUser,
  seedWorkspace,
  testStreams,
  toolAdmissionClosedAt,
  useRemovalSuite,
  whileHolding,
} from '@/lib/mothership/request/application/removal-stops-runs.test-helpers'
import { claimRunController } from '@/lib/mothership/request/lifecycle/controller-ownership'
import {
  acquirePendingChatStream,
  getLocalChatStreamLease,
  releasePendingChatStream,
} from '@/lib/mothership/request/session/abort'

async function runStatus(run: SeededRun) {
  const [row] = await db
    .select({ status: copilotRuns.status })
    .from(copilotRuns)
    .where(eq(copilotRuns.id, run.runId))
  return row?.status
}

/** Queues admission and deletion behind a held chat row in the order `first` names. */
async function queueOnChat<A, D>(
  chatId: string,
  first: 'admission' | 'deletion',
  admit: () => Promise<A>,
  remove: () => Promise<D>
): Promise<{ admission: Promise<A>; deletion: Promise<D> }> {
  return whileHolding(chatId, async (holder) => {
    const admission = first === 'admission' ? admit() : undefined
    const deletion = admission ? undefined : remove()
    const waiter = await lockWaiterBehind(holder)
    const queued = { admission: admission ?? admit(), deletion: deletion ?? remove() }
    await lockWaiterBehind(holder, waiter)
    return queued
  })
}

/** Runs whether or not the suite does, so a skipped suite never leaks the worker or env. */
afterAll(() => releaseWorker(worker, inheritedEnv))

describe('removing a run’s chat, owner or access stops the run', () => {
  useRemovalSuite(worker)

  it('lets a run continue while its chat, owner and access remain', async () => {
    const ownerId = await seedUser()
    const run = await seedRun({ userId: ownerId, workspaceId: await seedWorkspace(ownerId) })

    expect(await runControl(run)).toEqual(LIVE)
  })

  it('stops a deleted Mothership chat’s run at once, and a restore does not revive it', async () => {
    const ownerId = await seedUser()
    const workspaceId = await seedWorkspace(ownerId)
    const run = await seedRun({ userId: ownerId, workspaceId })
    const sibling = await seedRun({ userId: ownerId, workspaceId })

    expect(await softDeleteMothershipChat({ chatId: run.chatId, userId: ownerId })).toEqual({
      workspaceId,
      organizationId: null,
    })

    await expect.poll(pushedStops).toEqual([run.streamId])
    expect(await hasStop(run)).toBe(true)
    await expect.poll(() => runStatus(run)).toBe('cancelled')
    expect(await runControl(run)).toEqual(STOPPED)
    await db.update(copilotChats).set({ deletedAt: null }).where(eq(copilotChats.id, run.chatId))
    expect(await runControl(run)).toEqual(STOPPED)
    expect(await hasStop(sibling)).toBe(false)
    expect(await runControl(sibling)).toEqual(LIVE)
  })

  it('stops a permanently deleted copilot chat’s run', async () => {
    const ownerId = await seedUser()
    const run = await seedRun(
      { userId: ownerId, workspaceId: await seedWorkspace(ownerId) },
      'copilot'
    )

    expect(await deleteCopilotChat({ chatId: run.chatId, userId: ownerId })).not.toBeNull()

    await expect.poll(pushedStops).toEqual([run.streamId])
    expect(await runControl(run)).toEqual(STOPPED)
  })

  it('cancels the client workflow a permanently deleted chat’s run started', async () => {
    const ownerId = await seedUser()
    const run = await seedRun(
      { userId: ownerId, workspaceId: await seedWorkspace(ownerId) },
      'copilot'
    )
    const executionId = generateId()
    await db.insert(copilotAsyncToolCalls).values({
      runId: run.runId,
      toolCallId: generateId(),
      toolName: 'run_workflow',
      clientWorkflowExecutionId: executionId,
      executionStartedAt: new Date(),
    })

    expect(await deleteCopilotChat({ chatId: run.chatId, userId: ownerId })).not.toBeNull()

    await expect.poll(() => getRedisClient().exists(`execution:cancel:${executionId}`)).toBe(1)
  })

  it('still stops the run when the worker cannot take the pushed Stop', async () => {
    const ownerId = await seedUser()
    const run = await seedRun({ userId: ownerId, workspaceId: await seedWorkspace(ownerId) })
    worker.unreachable.add(run.streamId)

    expect(await softDeleteMothershipChat({ chatId: run.chatId, userId: ownerId })).not.toBeNull()

    expect(pushedStops()).toEqual([])
    expect(await runControl(run)).toEqual(STOPPED)
  })

  it('never lets a takeover adopt a run whose chat was deleted', async () => {
    const ownerId = await seedUser()
    const run = await seedRun({ userId: ownerId, workspaceId: await seedWorkspace(ownerId) })
    const [stored] = await db
      .select({ requestContext: copilotRuns.requestContext })
      .from(copilotRuns)
      .where(eq(copilotRuns.id, run.runId))
    await db
      .update(copilotChats)
      .set({ deletedAt: new Date() })
      .where(eq(copilotChats.id, run.chatId))

    const claimed = await claimRunController({
      runId: run.runId,
      chatId: run.chatId,
      previousToken: String((stored.requestContext as { controllerToken: string }).controllerToken),
      token: `${run.streamId}\n${generateId()}`,
      recoveryBackoff: { attempts: 1, claimedAt: Date.now(), notBefore: Date.now() },
    })

    expect(claimed).toBe(false)
  })

  /**
   * Admission and deletion both write the chat row, so they serialize on its lock; holding it
   * queues them in a chosen order, then releases them together.
   */
  it.each(['admission', 'deletion'] as const)(
    'never leaves a run admitted while its chat is being deleted, when %s reaches the chat first',
    async (first) => {
      const ownerId = await seedUser()
      const workspaceId = await seedWorkspace(ownerId)
      const chatId = await seedChat(ownerId, workspaceId)
      const streamId = generateId()
      testStreams.add(streamId)
      const sendClaim = { normalizedKey: `run-removal:${generateId()}`, claimToken: generateId() }
      await db
        .insert(idempotencyKey)
        .values({ key: sendClaim.normalizedKey, result: { claimToken: sendClaim.claimToken } })
      expect(await acquirePendingChatStream(chatId, streamId, 0)).toBe(true)
      const lease = getLocalChatStreamLease(chatId, streamId)
      if (!lease) throw new Error('The admission needs its chat lease')
      const content = 'Summarize the quarter'
      const admit = () =>
        admitChatTurn
          .execute({
            principal: createSessionPrincipal({ userId: ownerId, sessionId: generateId() }),
            input: {
              chatId,
              runId: generateId(),
              executionId: generateId(),
              requestId: generateId(),
              message: { id: streamId, content },
              recovery: {
                kind: 'interactive_stream',
                workerRoute: '/api/mothership',
                clientToolPickupExpected: false,
                request: {
                  userId: ownerId,
                  chatId,
                  messageId: streamId,
                  workspaceId,
                  message: content,
                },
              },
              lease,
              sendClaim,
              notifyWorkspaceStatus: false,
            },
          })
          .then(
            () => true,
            (error) => {
              if (!(error instanceof OrchestrationError) || error.code !== 'not_found') throw error
              return false
            }
          )
          .finally(() => releasePendingChatStream(chatId, streamId, lease))
      const remove = () => softDeleteMothershipChat({ chatId, userId: ownerId })

      const { admission, deletion } = await queueOnChat(chatId, first, admit, remove)

      const admitted = await admission
      expect(await deletion).not.toBeNull()
      const run = { userId: ownerId, chatId, streamId, runId: '', workspaceId }
      expect(admitted).toBe(first === 'admission')
      if (admitted) {
        await expect.poll(pushedStops).toEqual([streamId])
        expect(await hasStop(run)).toBe(true)
      }
      expect(await runControl(run)).toEqual(STOPPED)
    }
  )

  it('admits a headless run of a live chat as live', async () => {
    const ownerId = await seedUser()
    const workspaceId = await seedWorkspace(ownerId)

    const { run, seeded } = await admitHeadlessRun(
      ownerId,
      await seedChat(ownerId, workspaceId),
      workspaceId
    )

    expect(run).toMatchObject({ status: 'active', toolAdmissionClosedAt: null, completedAt: null })
    expect(await runControl(seeded)).toEqual(LIVE)
  })

  it('admits a headless run of a chat deleted before it as already stopped', async () => {
    const ownerId = await seedUser()
    const workspaceId = await seedWorkspace(ownerId)
    const chatId = await seedChat(ownerId, workspaceId)
    expect(await softDeleteMothershipChat({ chatId, userId: ownerId })).not.toBeNull()

    const { run, seeded } = await admitHeadlessRun(ownerId, chatId, workspaceId)

    expect(run.status).toBe('cancelled')
    expect(run.toolAdmissionClosedAt).not.toBeNull()
    expect(run.completedAt).not.toBeNull()
    expect(await runControl(seeded)).toEqual(STOPPED)
  })

  /**
   * A headless run is admitted without writing the chat row, so only its read of the chat
   * serializes it with a deletion: holding the row queues both in a chosen order.
   */
  it.each(['admission', 'deletion'] as const)(
    'never leaves a headless run live while its chat is being deleted, when %s reaches the chat first',
    async (first) => {
      const ownerId = await seedUser()
      const workspaceId = await seedWorkspace(ownerId)
      const chatId = await seedChat(ownerId, workspaceId)
      const admit = () => admitHeadlessRun(ownerId, chatId, workspaceId)
      const remove = () => softDeleteMothershipChat({ chatId, userId: ownerId })

      const { admission, deletion } = await queueOnChat(chatId, first, admit, remove)

      const { run, seeded } = await admission
      expect(await deletion).not.toBeNull()
      if (first === 'admission') {
        await expect.poll(pushedStops).toEqual([seeded.streamId])
        expect(await hasStop(seeded)).toBe(true)
      } else {
        expect(run.status).toBe('cancelled')
        expect(pushedStops()).toEqual([])
      }
      expect(await toolAdmissionClosedAt(seeded)).not.toBeNull()
      expect(await runControl(seeded)).toEqual(STOPPED)
    }
  )
})
