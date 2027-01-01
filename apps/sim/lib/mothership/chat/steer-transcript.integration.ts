/**
 * A Send-now steer in the stored transcript, against real PostgreSQL and Redis: the steer route
 * stashes its text, and the stream that persists the run stores it as a user message of that turn
 * only when the run reports applying it (`steering_applied`), ahead of the reply the turn ends
 * with. A steer the run never applied leaves no row, so a turn later sent under its id is stored
 * and answered like any other. A stored steer stays inside its turn for the chat's readers:
 * reloading the running chat and forking it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/** What the model worker is asked to copy when a chat is forked; the worker itself is stood in. */
const workerCopies = vi.hoisted(() => [] as Array<{ newChatId: string; upToMessageId: string }>)
vi.mock('@/lib/mothership/chat/fork-worker', () => ({
  copyWorkerConversation: async (copy: { newChatId: string; upToMessageId: string }) => {
    workerCopies.push(copy)
  },
  discardWorkerConversation: async () => undefined,
}))

import { db } from '@sim/db'
import { copilotChats, copilotMessages, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { forkChat } from '@/lib/mothership/chat/application/fork'
import { buildEffectiveChatTranscript } from '@/lib/mothership/chat/effective-transcript'
import { getAccessibleCopilotChatWithMessages } from '@/lib/mothership/chat/lifecycle'
import { getLiveAssistantMessageId } from '@/lib/mothership/chat/live-message-id'
import { appendCopilotChatMessages, isAppliedSteer } from '@/lib/mothership/chat/messages-store'
import { normalizeMessage, type PersistedMessage } from '@/lib/mothership/chat/persisted-message'
import { stashSteer } from '@/lib/mothership/chat/steered-messages'
import { finalizeAssistantTurn } from '@/lib/mothership/chat/terminal-state'
import {
  MothershipStreamV1EventType,
  MothershipStreamV1TextChannel,
} from '@/lib/mothership/generated/mothership-stream-v1'
import { createStreamingContext } from '@/lib/mothership/request/context/request-context'
import { applyStreamEvent } from '@/lib/mothership/request/handlers'
import type { ExecutionContext } from '@/lib/mothership/request/types'

const ownerId = generateId()
const workspaceId = generateId()

function userMessage(id: string, content: string): PersistedMessage {
  return { id, role: 'user', content, timestamp: new Date().toISOString() }
}

function reply(content: string): PersistedMessage {
  return { id: generateId(), role: 'assistant', content, timestamp: new Date().toISOString() }
}

/** What turn admission stores for a send: the chat marker and the turn's own message. */
async function admitTurn(chatId: string, streamId: string, content: string): Promise<void> {
  await db.update(copilotChats).set({ conversationId: streamId }).where(eq(copilotChats.id, chatId))
  await appendCopilotChatMessages(chatId, [userMessage(streamId, content)], { streamId })
}

async function chatRunning(streamId: string): Promise<string> {
  const [chat] = await db
    .insert(copilotChats)
    .values({ userId: ownerId, workspaceId, type: 'mothership' })
    .returning({ id: copilotChats.id })
  await admitTurn(chat.id, streamId, 'Build the report')
  return chat.id
}

/** The worker's `run`/`steering_applied` frame, through the stream that persists the run. */
async function runApplies(chatId: string, streamId: string, steeringId: string): Promise<void> {
  await applyStreamEvent(
    { type: 'run', payload: { kind: 'steering_applied', steeringId, eventSeq: 7, textOffset: 0 } },
    createStreamingContext({ chatId, messageId: streamId }),
    { userId: ownerId, workflowId: '', chatId } as ExecutionContext,
    {}
  )
}

async function transcript(chatId: string) {
  return db
    .select({
      id: copilotMessages.messageId,
      streamId: copilotMessages.streamId,
      content: copilotMessages.content,
    })
    .from(copilotMessages)
    .where(and(eq(copilotMessages.chatId, chatId), isNull(copilotMessages.deletedAt)))
    .orderBy(asc(copilotMessages.seq), asc(copilotMessages.createdAt))
}

async function ids(chatId: string) {
  return (await transcript(chatId)).map(({ id, streamId }) => ({ id, streamId }))
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Steer transcript fixture',
    email: `${ownerId}@steer-transcript.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Steer transcript fixture',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: ownerId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
})

afterAll(async () => {
  await db.delete(copilotChats).where(eq(copilotChats.workspaceId, workspaceId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, ownerId))
  await db.$client.end()
})

describe('steered messages in the stored transcript', () => {
  it('stores a steer when its run applies it, ahead of the reply the turn ends with', async () => {
    const streamId = generateId()
    const steeringId = generateId()
    const chatId = await chatRunning(streamId)
    await stashSteer({ chatId, streamId, steeringId, content: 'Use staging' })

    await runApplies(chatId, streamId, steeringId)
    const answer = reply('Done, from staging')
    const finalized = await finalizeAssistantTurn({
      chatId,
      userMessageId: streamId,
      userId: ownerId,
      assistantMessage: answer,
    })

    expect(finalized.appendedAssistant).toBe(true)
    expect(await ids(chatId)).toEqual([
      { id: streamId, streamId },
      { id: steeringId, streamId },
      { id: answer.id, streamId },
    ])
    expect((await transcript(chatId))[1].content).toMatchObject({ content: 'Use staging' })
  })

  it('stores no row for a steer its run never applied, so the turn sent under its id is answered', async () => {
    const streamId = generateId()
    const steeringId = generateId()
    const chatId = await chatRunning(streamId)
    await stashSteer({ chatId, streamId, steeringId, content: 'Use staging' })
    const stopped = reply('Stopped')
    await finalizeAssistantTurn({
      chatId,
      userMessageId: streamId,
      userId: ownerId,
      assistantMessage: stopped,
    })

    expect(await ids(chatId)).toEqual([
      { id: streamId, streamId },
      { id: stopped.id, streamId },
    ])
    await admitTurn(chatId, steeringId, 'Use staging')
    const answer = reply('Done, from staging')
    const finalized = await finalizeAssistantTurn({
      chatId,
      userMessageId: steeringId,
      userId: ownerId,
      assistantMessage: answer,
    })

    expect(finalized.appendedAssistant).toBe(true)
    expect(await ids(chatId)).toEqual([
      { id: streamId, streamId },
      { id: stopped.id, streamId },
      { id: steeringId, streamId: steeringId },
      { id: answer.id, streamId: steeringId },
    ])
  })

  it('stores a steer whose frame comes after Stop stored the reply ahead of that reply', async () => {
    const streamId = generateId()
    const steeringId = generateId()
    const chatId = await chatRunning(streamId)
    await stashSteer({ chatId, streamId, steeringId, content: 'Use staging' })
    const stopped = reply('Stopped')
    await finalizeAssistantTurn({
      chatId,
      userMessageId: streamId,
      userId: ownerId,
      assistantMessage: stopped,
    })

    await runApplies(chatId, streamId, steeringId)

    expect(await ids(chatId)).toEqual([
      { id: streamId, streamId },
      { id: steeringId, streamId },
      { id: stopped.id, streamId },
    ])
  })

  it('never stores a late steer after the next turn, whose reply is still stored', async () => {
    const streamId = generateId()
    const steeringId = generateId()
    const next = generateId()
    const chatId = await chatRunning(streamId)
    await stashSteer({ chatId, streamId, steeringId, content: 'Use staging' })
    const stopped = reply('Stopped')
    await finalizeAssistantTurn({
      chatId,
      userMessageId: streamId,
      userId: ownerId,
      assistantMessage: stopped,
    })
    await admitTurn(chatId, next, 'Now chart it')

    await runApplies(chatId, streamId, steeringId)
    const answer = reply('Charted')
    const finalized = await finalizeAssistantTurn({
      chatId,
      userMessageId: next,
      userId: ownerId,
      assistantMessage: answer,
    })

    expect(finalized.appendedAssistant).toBe(true)
    expect(await ids(chatId)).toEqual([
      { id: streamId, streamId },
      { id: steeringId, streamId },
      { id: stopped.id, streamId },
      { id: next, streamId: next },
      { id: answer.id, streamId: next },
    ])
  })

  it('stores a late steer of a run with no reply after its message, ahead of the next turn', async () => {
    const streamId = generateId()
    const steeringId = generateId()
    const next = generateId()
    const chatId = await chatRunning(streamId)
    await stashSteer({ chatId, streamId, steeringId, content: 'Use staging' })
    await finalizeAssistantTurn({ chatId, userMessageId: streamId, userId: ownerId })
    await admitTurn(chatId, next, 'Now chart it')

    await runApplies(chatId, streamId, steeringId)
    const answer = reply('Charted')
    const finalized = await finalizeAssistantTurn({
      chatId,
      userMessageId: next,
      userId: ownerId,
      assistantMessage: answer,
    })

    expect(finalized.appendedAssistant).toBe(true)
    expect(await ids(chatId)).toEqual([
      { id: streamId, streamId },
      { id: steeringId, streamId },
      { id: next, streamId: next },
      { id: answer.id, streamId: next },
    ])
  })

  it('stores a late steer of a turn that ended with no reply, and the next turn is answered', async () => {
    const streamId = generateId()
    const steeringId = generateId()
    const next = generateId()
    const chatId = await chatRunning(streamId)
    await stashSteer({ chatId, streamId, steeringId, content: 'Use staging' })
    await finalizeAssistantTurn({ chatId, userMessageId: streamId, userId: ownerId })

    await runApplies(chatId, streamId, steeringId)
    await admitTurn(chatId, next, 'Now chart it')
    const answer = reply('Charted')
    const finalized = await finalizeAssistantTurn({
      chatId,
      userMessageId: next,
      userId: ownerId,
      assistantMessage: answer,
    })

    expect(finalized.appendedAssistant).toBe(true)
    expect(await ids(chatId)).toEqual([
      { id: streamId, streamId },
      { id: steeringId, streamId },
      { id: next, streamId: next },
      { id: answer.id, streamId: next },
    ])
  })

  it('keeps two late steers of one turn in the order they were sent', async () => {
    const streamId = generateId()
    const first = generateId()
    const second = generateId()
    const chatId = await chatRunning(streamId)
    await stashSteer({ chatId, streamId, steeringId: first, content: 'Use staging' })
    await sleep(5)
    await stashSteer({ chatId, streamId, steeringId: second, content: 'And chart it' })
    await sleep(5)
    const stopped = reply('Stopped')
    await finalizeAssistantTurn({
      chatId,
      userMessageId: streamId,
      userId: ownerId,
      assistantMessage: stopped,
    })

    await runApplies(chatId, streamId, second)
    await runApplies(chatId, streamId, first)

    expect((await ids(chatId)).map(({ id }) => id)).toEqual([streamId, first, second, stopped.id])
    /** Sharing the reply's `seq`, they are ordered by when they were sent, never by a random id. */
    const [firstAt, secondAt] = await Promise.all(
      [first, second].map(async (messageId) => {
        const [row] = await db
          .select({ createdAt: copilotMessages.createdAt })
          .from(copilotMessages)
          .where(and(eq(copilotMessages.chatId, chatId), eq(copilotMessages.messageId, messageId)))
        return row.createdAt.getTime()
      })
    )
    expect(firstAt).toBeLessThan(secondAt)
  })

  it('marks only an applied steer’s id as one a turn may not be sent under', async () => {
    const streamId = generateId()
    const steeringId = generateId()
    const chatId = await chatRunning(streamId)
    await stashSteer({ chatId, streamId, steeringId, content: 'Use staging' })

    expect(await isAppliedSteer(chatId, steeringId)).toBe(false)
    await runApplies(chatId, streamId, steeringId)

    expect(await isAppliedSteer(chatId, steeringId)).toBe(true)
    expect(await isAppliedSteer(chatId, streamId)).toBe(false)
  })

  it('stores a replayed frame once, and never a steer stashed for another run', async () => {
    const streamId = generateId()
    const steeringId = generateId()
    const otherSteer = generateId()
    const chatId = await chatRunning(streamId)
    await stashSteer({ chatId, streamId, steeringId, content: 'Use staging' })
    await stashSteer({
      chatId,
      streamId: generateId(),
      steeringId: otherSteer,
      content: 'Elsewhere',
    })

    await runApplies(chatId, streamId, steeringId)
    await runApplies(chatId, streamId, steeringId)
    await runApplies(chatId, streamId, otherSteer)

    expect(await ids(chatId)).toEqual([
      { id: streamId, streamId },
      { id: steeringId, streamId },
    ])
  })
})

describe('a steered turn to the readers of its transcript', () => {
  /** A run still streaming after it applied a steer: its question, then the steer. */
  async function steeredTurn() {
    const streamId = generateId()
    const steeringId = generateId()
    const chatId = await chatRunning(streamId)
    await stashSteer({ chatId, streamId, steeringId, content: 'Use staging' })
    await runApplies(chatId, streamId, steeringId)
    return { chatId, streamId, steeringId }
  }

  it('shows the live reply of a run reloaded after it applied a steer', async () => {
    const { chatId, streamId } = await steeredTurn()
    const chat = await getAccessibleCopilotChatWithMessages(chatId, ownerId, {
      window: { kind: 'latest' },
    })
    if (!chat) throw new Error('chat not readable')

    const shown = buildEffectiveChatTranscript({
      messages: chat.messages.map((m) => normalizeMessage(m as Record<string, unknown>)),
      activeStreamId: streamId,
      streamSnapshot: {
        events: [
          {
            eventId: 1,
            streamId,
            event: {
              v: 1,
              seq: 1,
              ts: new Date().toISOString(),
              type: MothershipStreamV1EventType.text,
              stream: { streamId },
              payload: { channel: MothershipStreamV1TextChannel.assistant, text: 'Working on it' },
            },
          },
        ],
        previewSessions: [],
        status: 'active',
      },
    })

    expect(shown.at(-1)).toMatchObject({
      id: getLiveAssistantMessageId(streamId),
      role: 'assistant',
      content: 'Working on it',
    })
  })

  it('forks a steered reply from the turn it answers, and the copy keeps the steer in that turn', async () => {
    const { chatId, streamId, steeringId } = await steeredTurn()
    const answer = reply('Done, from staging')
    await finalizeAssistantTurn({
      chatId,
      userMessageId: streamId,
      userId: ownerId,
      assistantMessage: answer,
    })

    const forked = await forkChat.execute({
      principal: createSessionPrincipal({ userId: ownerId }),
      input: { chatId, upToMessageId: answer.id },
    })

    expect(workerCopies.at(-1)).toMatchObject({ newChatId: forked.id, upToMessageId: streamId })
    expect(await ids(forked.id)).toEqual([
      { id: streamId, streamId },
      { id: steeringId, streamId },
      { id: answer.id, streamId },
    ])
  })
})
