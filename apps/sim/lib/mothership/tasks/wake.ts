/**
 * The wake door of copilot background tasks (mothership docs/revamp/21-background-tasks.md
 * §6.3): the worker delivers a task's notification to an idle chat by asking sim to open a
 * turn with the notification as its message. It runs the same headless lifecycle the inbox
 * uses — no browser, sim executes the turn's tools and persists both messages — and
 * announces itself through the chat status channel exactly like a typed turn, so an open
 * chat attaches to the live stream and a closed one shows the new turn on return.
 */
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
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
import { isStandInChat } from '@/lib/mothership/chat/stand-in'
import { PROTOCOL_VERSION } from '@/lib/mothership/generated/protocol'
import type { TaskWakeRequest as WakeRequest } from '@/lib/mothership/generated/tasks'
import { resolveChatTurnModel } from '@/lib/mothership/model-options'
import { runHeadlessCopilotLifecycle } from '@/lib/mothership/request/lifecycle/headless'
import { releasePendingChatStream } from '@/lib/mothership/request/session/abort'
import { TASK_DELEGATION_AUDIENCE } from '@/lib/mothership/tasks/application/context'
import { authorizeTaskWake } from '@/lib/mothership/tasks/application/prepare-wake'
import { checkWorkspaceAccess } from '@/lib/workspaces/permissions/utils'

const logger = createLogger('CopilotTaskWake')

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
    /** A wake in a chat a stand-in turn ran in gets that turn's reach, not its owner's. */
    const userIsActing = !(await isStandInChat(chatId))
    const { mode, effort } = await authorizeTaskWake({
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
      // A typed turn's effort and model, so the wake reuses the chat's prompt cache.
      ...resolveChatTurnModel(mode, effort),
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
      ...(access.permission
        ? { userPermission: userIsActing ? access.permission : ('read' as const) }
        : {}),
      ...(userIsActing ? {} : { secretActorUserId: null }),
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
