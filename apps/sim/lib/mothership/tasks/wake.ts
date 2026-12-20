/**
 * The wake door of copilot background tasks (mothership docs/revamp/21-background-tasks.md
 * §6.3): the worker delivers a task's notification to an idle chat by asking sim to open a
 * turn with the notification as its message. It runs the same headless lifecycle the inbox
 * uses — no browser, sim executes the turn's tools and persists both messages — and
 * announces itself through the chat status channel exactly like a typed turn, so an open
 * chat attaches to the live stream and a closed one shows the new turn on return.
 */
import { db, mothershipInboxTask, user } from '@sim/db'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { and, eq, ne, or, sql } from 'drizzle-orm'
import {
  resolveBillingAttribution,
  resolveOrganizationBillingAttribution,
} from '@/lib/billing/core/attribution'
import {
  createTrustedCopilotPrincipal,
  createTrustedOrganizationCopilotPrincipal,
} from '@/lib/mothership/auth/application-delegation'
import { chatPubSub } from '@/lib/mothership/chat-status'
import { appendCopilotChatMessages } from '@/lib/mothership/chat/messages-store'
import {
  buildPersistedAssistantMessage,
  buildPersistedUserMessage,
} from '@/lib/mothership/chat/persisted-message'
import { PROTOCOL_VERSION } from '@/lib/mothership/generated/protocol'
import type { TaskWakeRequest as WakeRequest } from '@/lib/mothership/generated/tasks'
import { runHeadlessCopilotLifecycle } from '@/lib/mothership/request/lifecycle/headless'
import { releasePendingChatStream } from '@/lib/mothership/request/session/abort'
import { TASK_DELEGATION_AUDIENCE } from '@/lib/mothership/tasks/application/context'
import { authorizeTaskWake } from '@/lib/mothership/tasks/application/prepare-wake'
import { checkWorkspaceAccess } from '@/lib/workspaces/permissions/utils'

const logger = createLogger('CopilotTaskWake')

/**
 * Whether a wake turn is the chat owner's own request, so their access grants count. The worker
 * keeps no record of the turn that scheduled a task, so the chat decides: one an inbox message
 * from anyone but its owner reached ran as a stand-in for that sender, and any task it scheduled
 * may have come from such a turn.
 */
async function wakeTurnIsActing(chatId: string, userId: string): Promise<boolean> {
  const [standIn] = await db
    .select({ id: mothershipInboxTask.id })
    .from(mothershipInboxTask)
    .innerJoin(user, eq(user.id, userId))
    .where(
      and(
        eq(mothershipInboxTask.chatId, chatId),
        or(
          eq(mothershipInboxTask.senderAuthenticated, false),
          ne(sql`lower(${mothershipInboxTask.fromEmail})`, sql`lower(${user.email})`)
        )
      )
    )
    .limit(1)
  return !standIn
}

/** Runs the wake turn to completion; the caller has already answered the worker. */
export async function runWakeTurn(input: WakeRequest): Promise<void> {
  const { taskId, chatId, workspaceId, organizationId, userId, message, runId } = input
  const userMessageId = runId
  const owner = organizationId ? { organizationId, userId } : { workspaceId: workspaceId!, userId }
  chatPubSub.publishStatusChanged({
    ...owner,
    chatId,
    type: 'started',
    streamId: userMessageId,
  })
  try {
    const userIsActing = await wakeTurnIsActing(chatId, userId)
    const mode = await authorizeTaskWake({
      principal: organizationId
        ? createTrustedOrganizationCopilotPrincipal(
            { userId, userIsActing, organizationId, chatId, delegationId: `wake:${runId}` },
            { audience: TASK_DELEGATION_AUDIENCE, ttlMs: 60_000 }
          )
        : createTrustedCopilotPrincipal(
            {
              userId,
              userIsActing,
              workspaceId: workspaceId!,
              chatId,
              delegationId: `wake:${runId}`,
            },
            { audience: TASK_DELEGATION_AUDIENCE, ttlMs: 60_000 }
          ),
      input,
    })
    const [access, billingAttribution] = await Promise.all([
      workspaceId
        ? checkWorkspaceAccess(workspaceId, userId)
        : Promise.resolve({ permission: undefined }),
      organizationId
        ? resolveOrganizationBillingAttribution({ actorUserId: userId, organizationId })
        : resolveBillingAttribution({ actorUserId: userId, workspaceId: workspaceId! }),
    ])
    const requestPayload: Record<string, unknown> = {
      message,
      userId,
      protocolVersion: PROTOCOL_VERSION,
      mode,
      ...(organizationId ? { organizationId } : { workspaceId }),
      chatId,
      messageId: userMessageId,
      origin: 'task',
    }
    const result = await runHeadlessCopilotLifecycle(requestPayload, {
      userId,
      ...(organizationId ? { organizationId } : { workspaceId }),
      chatId,
      workerRoute: '/api/mothership',
      autoExecuteTools: true,
      interactive: false,
      billingAttribution,
      ...(access.permission ? { userPermission: access.permission } : {}),
      userIsActing,
    })
    if (result.success && !result.content && result.contentBlocks.length === 0) return
    const userMessage = buildPersistedUserMessage({
      id: userMessageId,
      content: message,
      origin: 'task',
      requestMode: mode,
    })
    const assistantMessage = buildPersistedAssistantMessage(result)
    await appendCopilotChatMessages(chatId, [userMessage, assistantMessage], {
      streamId: userMessageId,
    })
    logger.info('Wake turn complete', { taskId, chatId, success: result.success })
  } catch (error) {
    logger.error('Wake turn failed', { taskId, chatId, error: getErrorMessage(error) })
  } finally {
    await releasePendingChatStream(chatId, userMessageId)
    chatPubSub.publishStatusChanged({
      ...owner,
      chatId,
      type: 'completed',
      streamId: userMessageId,
    })
  }
}
