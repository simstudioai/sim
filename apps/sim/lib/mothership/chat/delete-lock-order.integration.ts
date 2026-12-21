/**
 * A chat writer that arrives while an owner of its chat is being deleted, or its workspace is
 * changing Project, against real PostgreSQL. Each competing operation is stopped at a row lock the
 * test holds, once it owns the row it is changing but before it reaches the chat; the writer is
 * then queued behind it, so the two hold locks in a fixed order on every run rather than only under
 * load. Only the model worker's copy of a forked conversation is stood in.
 */
import { authMock } from '@sim/testing/mocks/auth.mock'
import { describe, expect, it, vi } from 'vitest'

const ADMIN_KEY = vi.hoisted(() => {
  process.env.ADMIN_API_KEY = 'chat-delete-lock-order-fixture-key'
  return process.env.ADMIN_API_KEY
})

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/mothership/chat/fork-worker', () => ({
  copyWorkerConversation: async () => undefined,
  discardWorkerConversation: async () => undefined,
}))

import { db } from '@sim/db'
import {
  copilotAsyncToolCalls,
  copilotChats,
  copilotRuns,
  idempotencyKey,
  member,
  organization,
  project,
  session,
  user,
  workflow,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import { getErrorMessage, getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import { eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { FOREIGN_KEY_VIOLATION } from '@/lib/core/errors/database-query-error'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { sweepOrphanedRuns } from '@/lib/mothership/async-runs/orphaned-runs'
import {
  createRunSegment,
  insertRunSegment,
  withRunAdmissionLock,
} from '@/lib/mothership/async-runs/repository'
import { admitChatTurn, moveChatToTurn } from '@/lib/mothership/chat/application/admit-turn'
import { forkChat } from '@/lib/mothership/chat/application/fork'
import { deleteCopilotChat, softDeleteMothershipChat } from '@/lib/mothership/chat/deletion'
import { appendCopilotChatMessages } from '@/lib/mothership/chat/messages-store'
import { buildPersistedUserMessage } from '@/lib/mothership/chat/persisted-message'
import {
  holdChat,
  lockWaiterBehind,
  organizationIds,
  type SeededRun,
  seedRun,
  seedUser,
  seedWorkspace,
  useRemovalSuite,
  whileHoldingLock,
} from '@/lib/mothership/request/application/removal-stops-runs.test-helpers'
import { claimRunController } from '@/lib/mothership/request/lifecycle/controller-ownership'
import {
  acquirePendingChatStream,
  getLocalChatStreamLease,
  releasePendingChatStream,
} from '@/lib/mothership/request/session/abort'
import { deleteUserAccount } from '@/lib/users/account-deletion'
import { DELETE as deleteOrganization } from '@/app/api/v1/admin/organizations/[id]/route'
import { unlinkForkEdge } from '@/ee/workspace-forking/lib/lineage/unlink'

/**
 * Starts `change` against the locks `hold` takes, queues `write` behind it once it is blocked
 * there, then lets both finish.
 */
async function writeDuring<T>(
  hold: (tx: DbTransaction) => Promise<unknown>,
  change: () => Promise<T>,
  write: () => Promise<unknown>
) {
  /** Wrapped, so the locks are released before anything waits for the outcomes. */
  const { outcomes } = await whileHoldingLock(hold, async (holder) => {
    const changing = change()
    changing.catch(() => undefined)
    const changer = await lockWaiterBehind(holder)
    const outcomes = Promise.allSettled([changing, write()])
    await lockWaiterBehind(changer)
    return { outcomes }
  })
  const [changed, written] = await outcomes
  return { changed, written }
}

/** What a writer ends with: its value, or its refusal's code. */
function outcomeOf(written: PromiseSettledResult<unknown>): unknown {
  if (written.status === 'fulfilled') return written.value
  const { reason } = written
  if (reason instanceof OrchestrationError) return reason.code
  return getPostgresErrorCode(reason) ?? getErrorMessage(reason)
}

const LOCK_NOT_AVAILABLE = '55P03'

async function chatExists(chatId: string) {
  const rows = await db
    .select({ id: copilotChats.id })
    .from(copilotChats)
    .where(eq(copilotChats.id, chatId))
  return rows.length > 0
}

const holdMemberships = (organizationId: string) => (tx: DbTransaction) =>
  tx
    .select({ id: member.id })
    .from(member)
    .where(eq(member.organizationId, organizationId))
    .for('update')

/**
 * Gives the run an open tool call and holds it: a deletion settles its runs' open calls after
 * writing the runs, and before the cascades that reach other people's chats.
 */
async function holdOpenCall({ runId }: SeededRun) {
  const toolCallId = generateId()
  await db.insert(copilotAsyncToolCalls).values({ runId, toolCallId, toolName: 'browser_open_url' })
  return (tx: DbTransaction) =>
    tx
      .select({ id: copilotAsyncToolCalls.id })
      .from(copilotAsyncToolCalls)
      .where(eq(copilotAsyncToolCalls.toolCallId, toolCallId))
      .for('update')
}

/** Moves the runs to chat ids that sort in the order given, which is the order the sweep locks them. */
async function inChatIdOrder(runs: SeededRun[]): Promise<SeededRun[]> {
  const chatIds = runs.map(() => generateId()).sort(compareStrings)
  return Promise.all(
    runs.map(async (run, index) => {
      const chatId = chatIds[index]
      const [chat] = await db.select().from(copilotChats).where(eq(copilotChats.id, run.chatId))
      await db.insert(copilotChats).values({ ...chat, id: chatId })
      await db.update(copilotRuns).set({ chatId }).where(eq(copilotRuns.id, run.runId))
      await db.delete(copilotChats).where(eq(copilotChats.id, run.chatId))
      return { ...run, chatId }
    })
  )
}

/**
 * A run no removal touches. The sweep only logs a batch it loses to a deadlock, so settling this
 * one is what shows it kept its batch.
 */
async function seedBystander() {
  const userId = await seedUser()
  return seedRun({ userId, workspaceId: await seedWorkspace(userId) })
}

/** Ages the runs past the sweep's recovery window. */
const makeIdle = (runs: SeededRun[]) =>
  db
    .update(copilotRuns)
    .set({ updatedAt: sql`now() - interval '2 hours'` })
    .where(
      inArray(
        copilotRuns.id,
        runs.map(({ runId }) => runId)
      )
    )

/** Someone else's run in a Copilot chat tied to the account only through one of its workflows. */
async function seedWorkflowRun(owner: { userId: string; workspaceId: string | null }) {
  const workflowId = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    ...owner,
    name: 'Lock order fixture',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const personId = await seedUser()
  const run = await seedRun(
    { userId: personId, workspaceId: await seedWorkspace(personId) },
    'copilot'
  )
  const onWorkflow = { workflowId, workspaceId: null }
  await db.update(copilotChats).set(onWorkflow).where(eq(copilotChats.id, run.chatId))
  await db.update(copilotRuns).set(onWorkflow).where(eq(copilotRuns.id, run.runId))
  return run
}

/** A member's Assistant chat in an organization, with one question and a live run. */
async function seedOrganizationChat(): Promise<SeededRun & { organizationId: string }> {
  const ownerId = await seedUser()
  const userId = await seedUser()
  const organizationId = generateId()
  organizationIds.push(organizationId)
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Lock order fixture', slug: organizationId })
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
    { id: generateId(), organizationId, userId, role: 'member' },
  ])
  const run = await seedRun({ userId, organizationId })
  await db
    .update(copilotChats)
    .set({ config: { conversationMode: 'assistant' } })
    .where(eq(copilotChats.id, run.chatId))
  await askQuestion(run)
  return { ...run, organizationId }
}

const askQuestion = ({ chatId, streamId }: SeededRun) =>
  appendCopilotChatMessages(chatId, [
    buildPersistedUserMessage({
      id: streamId,
      content: 'Who owns the launch?',
      requestMode: 'assistant',
    }),
  ])

async function sendTurn({ userId, chatId, organizationId }: SeededRun) {
  const streamId = generateId()
  const content = 'Summarize the quarter'
  const sendClaim = { normalizedKey: `lock-order:${generateId()}`, claimToken: generateId() }
  await db
    .insert(idempotencyKey)
    .values({ key: sendClaim.normalizedKey, result: { claimToken: sendClaim.claimToken } })
  expect(await acquirePendingChatStream(chatId, streamId, 0)).toBe(true)
  const lease = getLocalChatStreamLease(chatId, streamId)
  if (!lease) throw new Error('The admission needs its chat lease')
  try {
    return await admitChatTurn.execute({
      principal: createSessionPrincipal({ userId, sessionId: generateId() }),
      input: {
        chatId,
        runId: generateId(),
        executionId: generateId(),
        requestId: generateId(),
        message: { id: streamId, content, requestMode: 'assistant' },
        recovery: {
          kind: 'interactive_stream',
          workerRoute: '/api/mothership',
          clientToolPickupExpected: false,
          requestMode: 'assistant',
          request: {
            userId,
            chatId,
            messageId: streamId,
            organizationId,
            message: content,
            mode: 'assistant',
          },
        },
        lease,
        sendClaim,
        notifyWorkspaceStatus: false,
      },
    })
  } finally {
    await releasePendingChatStream(chatId, streamId, lease)
  }
}

/** The writes of a send whose access was checked just before it was withdrawn. */
function admitAuthorizedTurn({ userId, chatId, workspaceId }: SeededRun) {
  const streamId = generateId()
  return withRunAdmissionLock(userId, streamId, async (tx) => {
    await moveChatToTurn(tx, { userId, chatId, workspaceId }, { messageId: streamId })
    return insertRunSegment(tx, {
      executionId: generateId(),
      chatId,
      userId,
      workspaceId,
      streamId,
    })
  })
}

const startHeadlessRun = ({ userId, chatId, workspaceId, organizationId }: SeededRun) =>
  createRunSegment({
    executionId: generateId(),
    chatId,
    userId,
    workspaceId,
    organizationId,
    streamId: generateId(),
  })

const startUnscopedRun = ({ userId, chatId }: SeededRun) =>
  createRunSegment({ executionId: generateId(), chatId, userId, streamId: generateId() })

const fork = ({ userId, chatId, streamId }: SeededRun) =>
  forkChat.execute({
    principal: createSessionPrincipal({ userId }),
    input: { chatId, upToMessageId: streamId },
  })

async function takeOver({ runId, chatId, streamId }: SeededRun) {
  const [stored] = await db
    .select({ token: sql<string>`${copilotRuns.requestContext}->>'controllerToken'` })
    .from(copilotRuns)
    .where(eq(copilotRuns.id, runId))
  return claimRunController({
    runId,
    chatId,
    previousToken: stored.token,
    token: `${streamId}\n${generateId()}`,
    recoveryBackoff: { attempts: 1, claimedAt: Date.now(), notBefore: Date.now() },
  })
}

type ChatWriter = [name: string, write: (run: SeededRun) => Promise<unknown>, outcome: unknown]

const SOFT_DELETE: ChatWriter = [
  'the chat is moved to Recently Deleted',
  (run) => softDeleteMothershipChat(run),
  null,
]
const HARD_DELETE: ChatWriter = [
  'the chat is permanently deleted',
  (run) => deleteCopilotChat(run),
  null,
]

describe('writing a chat while its owner is deleted or changed', () => {
  useRemovalSuite({ stops: [], unreachable: new Set() })

  it.each<ChatWriter>([
    ['a turn is sent', sendTurn, 'not_found'],
    ['a headless run starts', startHeadlessRun, FOREIGN_KEY_VIOLATION],
    [
      'a headless run starts without naming its owner',
      startUnscopedRun,
      'Resource requires exactly one workspace or organization owner',
    ],
    SOFT_DELETE,
    HARD_DELETE,
    ['the chat is forked', fork, 'not_found'],
  ])('deletes an organization while %s', async (_name, write, outcome) => {
    const run = await seedOrganizationChat()

    const { changed, written } = await writeDuring(
      /** The organization's memberships cascade before its chats. */
      holdMemberships(run.organizationId),
      async () => {
        const response = await deleteOrganization(
          new NextRequest(
            `http://localhost:3000/api/v1/admin/organizations/${run.organizationId}?confirmSlug=${run.organizationId}`,
            { method: 'DELETE', headers: { 'x-admin-key': ADMIN_KEY } }
          ),
          createRouteContext({ id: run.organizationId })
        )
        return { status: response.status, body: await response.json() }
      },
      () => write(run)
    )

    expect(outcomeOf(written)).toEqual(outcome)
    expect(changed).toMatchObject({ status: 'fulfilled', value: { status: 200 } })
    expect(await chatExists(run.chatId)).toBe(false)
  })

  it.each([SOFT_DELETE, HARD_DELETE])(
    'deletes an account while %s',
    async (_name, write, outcome) => {
      const userId = await seedUser()
      const workspaceId = await seedWorkspace(userId)
      const [first, second] = [
        await seedRun({ userId, workspaceId }),
        await seedRun({ userId, workspaceId }),
      ].sort((a, b) => compareStrings(a.chatId, b.chatId))

      const { changed, written } = await writeDuring(
        /** The deletion locks the account, then its live chats in id order. */
        holdChat(first.chatId),
        () => deleteUserAccount(userId, { recordIdentity: false }),
        () => write(second)
      )

      expect(outcomeOf(written)).toEqual(outcome)
      expect(changed.status).toBe('fulfilled')
      expect(await chatExists(second.chatId)).toBe(false)
    }
  )

  it.each<ChatWriter>([
    ['sends a turn', admitAuthorizedTurn, 'not_found'],
    ['starts a headless run', startHeadlessRun, FOREIGN_KEY_VIOLATION],
    ['moves their chat to Recently Deleted', SOFT_DELETE[1], null],
    ['permanently deletes their chat', HARD_DELETE[1], null],
  ])(
    'deletes an account’s workspace while someone who lost access to it %s',
    async (_name, write, outcome) => {
      const userId = await seedUser()
      const workspaceId = await seedWorkspace(userId)
      const own = await seedRun({ userId, workspaceId })
      const formerMember = await seedRun({ userId: await seedUser(), workspaceId })

      const { changed, written } = await writeDuring(
        /** The deletion locks its workspaces before its chats. */
        holdChat(own.chatId),
        () => deleteUserAccount(userId, { recordIdentity: false }),
        () => write(formerMember)
      )

      expect(outcomeOf(written)).toEqual(outcome)
      expect(changed.status).toBe('fulfilled')
      expect(await chatExists(formerMember.chatId)).toBe(false)
    }
  )

  it('deletes an account while another controller takes over its turn', async () => {
    const userId = await seedUser()
    const run = await seedRun({ userId, workspaceId: await seedWorkspace(userId) })

    const { changed, written } = await writeDuring(
      await holdOpenCall(run),
      () => deleteUserAccount(userId, { recordIdentity: false }),
      () => takeOver(run)
    )

    expect(outcomeOf(written)).toBe(false)
    expect(changed.status).toBe('fulfilled')
    expect(await chatExists(run.chatId)).toBe(false)
  })

  it('deletes an account’s workspace while the sweep settles a former member’s run in it', async () => {
    const userId = await seedUser()
    const workspaceId = await seedWorkspace(userId)
    /** The sweep locks the former member's chat, then the person's. */
    const [formerMember, own] = await inChatIdOrder([
      await seedRun({ userId: await seedUser(), workspaceId }),
      await seedRun({ userId, workspaceId }),
    ])
    const bystander = await seedBystander()
    await makeIdle([formerMember, own, bystander])

    const { changed, written } = await writeDuring(
      await holdOpenCall(own),
      () => deleteUserAccount(userId, { recordIdentity: false }),
      sweepOrphanedRuns
    )

    expect(outcomeOf(written)).toEqual({ settledRunIds: [bystander.runId] })
    expect(changed.status).toBe('fulfilled')
    expect(await chatExists(formerMember.chatId)).toBe(false)
  })

  it('locks an account’s chats in the order the sweep does', async () => {
    const userId = await seedUser()
    const workspaceId = await seedWorkspace(userId)
    const runs = await inChatIdOrder([
      await seedRun({ userId, workspaceId }),
      await seedRun({ userId, workspaceId }),
      await seedRun({ userId, workspaceId }),
    ])
    const bystander = await seedBystander()
    await makeIdle([...runs, bystander])

    const { changed, written } = await writeDuring(
      /** Stops the deletion halfway through its chats. */
      holdChat(runs[1].chatId),
      () => deleteUserAccount(userId, { recordIdentity: false }),
      sweepOrphanedRuns
    )

    expect(outcomeOf(written)).toEqual({ settledRunIds: [bystander.runId] })
    expect(changed.status).toBe('fulfilled')
  })

  /** Each way a removal cascades to a chat; the workflow ones are other people's Copilot chats. */
  it.each<[string, (owner: { userId: string; workspaceId: string }) => Promise<SeededRun>]>([
    [
      'the person’s own, in an organization they left',
      async ({ userId }) => {
        const { organizationId } = await seedOrganizationChat()
        return seedRun({ userId, organizationId })
      },
    ],
    [
      'a former member’s in the workspace',
      async ({ workspaceId }) => seedRun({ userId: await seedUser(), workspaceId }),
    ],
    [
      'someone’s on a workflow in the workspace',
      ({ userId, workspaceId }) => seedWorkflowRun({ userId, workspaceId }),
    ],
    [
      'someone’s on the person’s own workflow',
      ({ userId }) => seedWorkflowRun({ userId, workspaceId: null }),
    ],
  ])(
    'deletes an account when a run the sweep read has finished, in a chat that is %s',
    async (_name, seedFinished) => {
      const userId = await seedUser()
      const workspaceId = await seedWorkspace(userId)
      const bystander = await seedBystander()
      const finished = await seedFinished({ userId, workspaceId })
      const live = await seedRun({ userId, workspaceId })
      const runs = await inChatIdOrder([bystander, finished, live])
      await makeIdle(runs)

      const { outcomes } = await whileHoldingLock(await holdOpenCall(runs[2]), async (call) => {
        const { sweep, deletion, deleter } = await whileHoldingLock(
          holdChat(runs[0].chatId),
          async (chat) => {
            const sweep = sweepOrphanedRuns()
            await lockWaiterBehind(chat)
            /** The sweep has read its candidates, and holds none of their chats yet. */
            await db
              .update(copilotRuns)
              .set({ status: 'complete' })
              .where(eq(copilotRuns.id, runs[1].runId))
            const deletion = deleteUserAccount(userId, { recordIdentity: false })
            deletion.catch(() => undefined)
            return { sweep, deletion, deleter: await lockWaiterBehind(call) }
          }
        )
        await lockWaiterBehind(deleter)
        return { outcomes: Promise.allSettled([sweep, deletion]) }
      })
      const [swept, deleted] = await outcomes

      expect(outcomeOf(swept)).toEqual({ settledRunIds: [runs[0].runId] })
      expect(deleted.status).toBe('fulfilled')
      expect(await chatExists(runs[1].chatId)).toBe(false)
    }
  )

  it.each<ChatWriter>([SOFT_DELETE, HARD_DELETE, ['the chat is forked', fork, 'not_found']])(
    'removes a user while %s',
    async (_name, write, outcome) => {
      const run = await seedOrganizationChat()
      const sessionId = generateId()
      const now = new Date()
      await db.insert(session).values({
        id: sessionId,
        token: sessionId,
        userId: run.userId,
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
      })

      const { changed, written } = await writeDuring(
        /** The account's sessions cascade before its chats. */
        (tx) =>
          tx
            .select({ id: session.id })
            .from(session)
            .where(eq(session.id, sessionId))
            .for('update'),
        /** The bare delete `/admin/remove-user` issues. */
        async () => {
          await db.delete(user).where(eq(user.id, run.userId))
        },
        () => write(run)
      )

      expect(outcomeOf(written)).toEqual(outcome)
      expect(changed.status).toBe('fulfilled')
      expect(await chatExists(run.chatId)).toBe(false)
    }
  )

  it('disconnects a forked workspace while a chat below it is forked', async () => {
    const userId = await seedUser()
    const parentWorkspaceId = await seedWorkspace(userId)
    /** In id order, so the disconnect moves the held workspace first by scan or by index. */
    const [childWorkspaceId, workspaceId] = [generateId(), generateId()].sort(compareStrings)
    await seedWorkspace(userId, [], {
      id: childWorkspaceId,
      forkedFromWorkspaceId: parentWorkspaceId,
    })
    await seedWorkspace(userId, [], { id: workspaceId, forkedFromWorkspaceId: childWorkspaceId })
    const run = await seedRun({ userId, workspaceId })
    await askQuestion(run)

    try {
      const { changed, written } = await writeDuring(
        /** Lets the disconnect lock both workspaces, but not yet change their Project. */
        (tx) =>
          tx
            .select({ id: workspace.id })
            .from(workspace)
            .where(eq(workspace.id, childWorkspaceId))
            .for('key share'),
        () => unlinkForkEdge({ childWorkspaceId, parentWorkspaceId }),
        () => fork(run)
      )

      expect(outcomeOf(written)).toMatchObject({ success: true })
      expect(changed).toMatchObject({ status: 'fulfilled', value: { unlinked: true } })
    } finally {
      /** The disconnect created a Project the shared teardown does not know. */
      await deleteWorkspaceFixture(db, eq(workspace.ownerId, userId))
      await db.delete(project).where(eq(project.ownerId, userId))
    }
  })

  it('gives up a chat deletion whose account stays locked', async () => {
    const userId = await seedUser()
    const workspaceId = await seedWorkspace(userId)
    const chats = [await seedRun({ userId, workspaceId }), await seedRun({ userId, workspaceId })]

    const outcomes = await whileHoldingLock(
      (tx) => tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update'),
      () => Promise.allSettled([softDeleteMothershipChat(chats[0]), deleteCopilotChat(chats[1])])
    )

    expect(outcomes.map(outcomeOf)).toEqual([LOCK_NOT_AVAILABLE, LOCK_NOT_AVAILABLE])
    const kept = await db
      .select({ deletedAt: copilotChats.deletedAt })
      .from(copilotChats)
      .where(eq(copilotChats.userId, userId))
    expect(kept).toEqual([{ deletedAt: null }, { deletedAt: null }])
  })
})
