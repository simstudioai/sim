import {
  copilotChats,
  copilotRuns,
  db,
  foldedEmail,
  mothershipInboxTask,
  user,
  workspace,
} from '@sim/db'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { normalizeEmail } from '@sim/utils/string'
import { and, eq, isNull, ne, notExists, sql } from 'drizzle-orm'
import { getActivelyBannedUserIds, isEmailBlocked } from '@/lib/auth/ban'
import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { chatPubSub } from '@/lib/mothership/chat-status'
import { resolveOrCreateChat } from '@/lib/mothership/chat/lifecycle'
import { persistCopilotChatTurn } from '@/lib/mothership/chat/messages-store'
import {
  buildPersistedAssistantMessage,
  buildPersistedUserMessage,
  type PersistedFileAttachment,
} from '@/lib/mothership/chat/persisted-message'
import { markStandInChat, standInSelection } from '@/lib/mothership/chat/stand-in'
import { MOTHERSHIP_CHAT_DEFAULT_MODEL } from '@/lib/mothership/constants'
import { PROTOCOL_VERSION } from '@/lib/mothership/generated/protocol'
import * as agentmail from '@/lib/mothership/inbox/agentmail-client'
import { prepareInboxAttachments } from '@/lib/mothership/inbox/attachments'
import { formatEmailAsMessage } from '@/lib/mothership/inbox/format'
import { sendInboxResponse } from '@/lib/mothership/inbox/response'
import type { AgentMailAttachment, InboxTask } from '@/lib/mothership/inbox/types'
import { runHeadlessCopilotLifecycle } from '@/lib/mothership/request/lifecycle/headless'
import { requestChatTitle } from '@/lib/mothership/request/lifecycle/start'
import type { OrchestratorResult } from '@/lib/mothership/request/types'
import { normalizeSecretMountPolicy } from '@/lib/mothership/secret-mount-policy'
import {
  checkWorkspaceAccess,
  getUserEntityPermissions,
  type PermissionType,
} from '@/lib/workspaces/permissions/utils'
import { WORKSPACE_RETIRED_MESSAGE } from '@/lib/workspaces/retirement/state'
import { getWorkspaceBilledAccountUserId } from '@/lib/workspaces/utils'

const logger = createLogger('InboxExecutor')

const MAX_BODY_LENGTH = 50_000

/**
 * Execute a mothership inbox task end-to-end:
 * 1. Load task and workspace
 * 2. Resolve user identity
 * 3. Resolve or create chat
 * 4. Build execution context
 * 5. Run orchestrator
 * 6. Send response email
 * 7. Update task status
 */
export async function executeInboxTask(taskId: string): Promise<void> {
  const [inboxTask] = await db
    .select()
    .from(mothershipInboxTask)
    .where(eq(mothershipInboxTask.id, taskId))
    .limit(1)

  if (!inboxTask) {
    logger.error('Inbox task not found', { taskId })
    return
  }

  if (inboxTask.status === 'completed' || inboxTask.status === 'failed') {
    logger.info('Inbox task already terminal, skipping', { taskId, status: inboxTask.status })
    return
  }

  const [ws] = await db
    .select({
      id: workspace.id,
      ownerId: workspace.ownerId,
      inboxProviderId: workspace.inboxProviderId,
      inboxSecretScope: workspace.inboxSecretScope,
      inboxMountedSecrets: workspace.inboxMountedSecrets,
      retiredAt: workspace.retiredAt,
    })
    .from(workspace)
    .where(eq(workspace.id, inboxTask.workspaceId))
    .limit(1)

  if (!ws) {
    logger.error('Workspace not found for inbox task', {
      taskId,
      workspaceId: inboxTask.workspaceId,
    })
    await markTaskFailed(taskId, 'Workspace not found')
    return
  }

  if (ws.retiredAt) {
    await markTaskFailed(taskId, WORKSPACE_RETIRED_MESSAGE)
    return
  }

  let chatId: string | null = null
  let responseSent = false

  try {
    const [[claimed], actor] = await Promise.all([
      db
        .update(mothershipInboxTask)
        .set({ status: 'processing', processingStartedAt: new Date() })
        .where(and(eq(mothershipInboxTask.id, taskId), eq(mothershipInboxTask.status, 'received')))
        .returning({ id: mothershipInboxTask.id }),
      resolveInboxExecutionActor(inboxTask, ws),
    ])
    const userId = actor.executionUserId

    if (!claimed) {
      logger.info('Task already claimed by another execution, skipping', { taskId })
      return
    }

    chatId = await resolveContinuedChatId(inboxTask, actor)

    // Blocked senders and banned accounts must not drive the agent; the sender
    // email is checked directly (domain list + the sender's own account ban)
    // because non-members resolve to the workspace owner, and the workspace
    // billed account is checked to match preprocessExecution's gate. Fails
    // closed on lookup errors. No email response in any of these paths —
    // never mail a suspended account.
    let blockReason: string | null = null
    try {
      const [senderBlocked, billedAccountUserId] = await Promise.all([
        isEmailBlocked(inboxTask.fromEmail),
        getWorkspaceBilledAccountUserId(ws.id),
      ])
      const bannedUserIds = await getActivelyBannedUserIds(
        billedAccountUserId ? [userId, billedAccountUserId] : [userId]
      )
      if (senderBlocked || bannedUserIds.length > 0) {
        logger.warn('Blocking inbox task: sender, resolved user, or billed account is banned', {
          taskId,
          userId,
          senderBlocked,
          bannedUserIds,
        })
        blockReason = 'User account is suspended'
      }
    } catch (error) {
      logger.error('Inbox task ban check failed; failing closed', {
        taskId,
        error: getErrorMessage(error, 'Unknown error'),
      })
      blockReason = 'Unable to verify account status'
    }
    if (blockReason) {
      responseSent = true
      await markTaskFailed(taskId, blockReason)
      return
    }

    if (!chatId) {
      const chatResult = await resolveOrCreateChat({
        userId,
        workspaceId: ws.id,
        model: MOTHERSHIP_CHAT_DEFAULT_MODEL,
        type: 'mothership',
      })
      chatId = chatResult.chatId
      /** Before anything can fail, so an external sender's chat never passes for the owner's own. */
      if (actor.secretActorUserId === null) await markStandInChat(chatId)

      await db.update(mothershipInboxTask).set({ chatId }).where(eq(mothershipInboxTask.id, taskId))

      const titleInput =
        inboxTask.subject !== '(no subject)'
          ? `${inboxTask.subject}\n\n${inboxTask.bodyPreview || ''}`
          : inboxTask.bodyPreview || inboxTask.bodyText?.substring(0, 500) || ''

      requestChatTitle({
        message: titleInput,
        model: 'claude-opus-4-8',
        userId,
        userIsActing: actor.secretActorUserId !== null,
        workspaceId: ws.id,
      })
        .then(async (title) => {
          if (title && chatId) {
            // Only stamp the generated title while the chat has none. This
            // resolves asynchronously, so a user could rename the chat in the
            // meantime; the `isNull` guard makes the write lose that race
            // instead of clobbering the explicit rename.
            const stamped = await db
              .update(copilotChats)
              .set({ title })
              .where(and(eq(copilotChats.id, chatId), isNull(copilotChats.title)))
              .returning({ id: copilotChats.id })
            // The rename won — do not announce a title the row no longer holds.
            if (stamped.length === 0) return
            chatPubSub.publishStatusChanged({
              workspaceId: ws.id,
              chatId,
              type: 'renamed',
            })
          }
        })
        .catch((err) => {
          logger.warn('Failed to generate chat title', { chatId, err })
        })

      chatPubSub.publishStatusChanged({
        workspaceId: ws.id,
        chatId,
        type: 'created',
      })
    }

    const userMessageId = generateId()

    if (chatId) {
      chatPubSub.publishStatusChanged({
        workspaceId: ws.id,
        chatId,
        type: 'started',
        streamId: userMessageId,
      })
    }

    const attachmentChatId = chatId
    const fetchAttachments = async () => {
      let attachments: AgentMailAttachment[] = []
      if (inboxTask.hasAttachments && ws.inboxProviderId && inboxTask.agentmailMessageId) {
        try {
          const fullMessage = await agentmail.getMessage(
            ws.inboxProviderId,
            inboxTask.agentmailMessageId
          )
          attachments = fullMessage.attachments || []
        } catch (attachErr) {
          logger.warn('Failed to fetch attachment metadata', { taskId, attachErr })
        }
      }
      const downloaded = await prepareInboxAttachments({
        attachments,
        inboxProviderId: ws.inboxProviderId,
        messageId: inboxTask.agentmailMessageId,
        taskId,
        userId,
        workspaceId: ws.id,
        chatId: attachmentChatId,
        userMessageId,
      })
      return { attachments, ...downloaded }
    }

    const workspaceAccess = await checkWorkspaceAccess(ws.id, userId)
    const userPermission = inboxToolPermission(actor, workspaceAccess.permission)
    const secretMountPolicy = normalizeSecretMountPolicy({
      secretScope: ws.inboxSecretScope,
      mountedSecrets: ws.inboxMountedSecrets,
    })
    const [attachmentResult, billingAttribution] = await Promise.all([
      fetchAttachments(),
      resolveBillingAttribution({ actorUserId: userId, workspaceId: ws.id }),
    ])
    const { attachments, context, storedAttachments } = attachmentResult

    const truncatedTask = {
      ...inboxTask,
      bodyText: inboxTask.bodyText?.substring(0, MAX_BODY_LENGTH) ?? null,
      bodyHtml: inboxTask.bodyHtml?.substring(0, MAX_BODY_LENGTH) ?? null,
    }
    const messageContent = formatEmailAsMessage(truncatedTask, attachments)

    /** Inbox attachments use the same chat-owned uploads and CLI paths as chat.
     * Ingestion binds server-fetched bytes; it does not change the model's tool authority. */
    const requestPayload: Record<string, unknown> = {
      message: messageContent,
      userId,
      protocolVersion: PROTOCOL_VERSION,
      workspaceId: ws.id,
      chatId,
      messageId: userMessageId,
      ...(context.length > 0 ? { context } : {}),
    }

    const result = await runHeadlessCopilotLifecycle(requestPayload, {
      userId,
      workspaceId: ws.id,
      chatId: chatId ?? undefined,
      workerRoute: '/api/mothership',
      autoExecuteTools: true,
      interactive: false,
      billingAttribution,
      ...(userPermission ? { userPermission } : {}),
      secretActorUserId: actor.secretActorUserId,
      userIsActing: actor.secretActorUserId !== null,
      secretMountPolicy,
    })

    const cleanContent = stripThinkingTags(result.content || '')

    if (chatId) {
      await persistChatMessages(
        chatId,
        ws.id,
        userMessageId,
        messageContent,
        {
          ...result,
          content: cleanContent,
        },
        storedAttachments
      )
    }

    const finalStatus = result.success ? 'completed' : 'failed'
    const updatedTask = { ...inboxTask, chatId }
    const errorStr = result.error || result.errors?.join('; ')

    const responseMessageId = await sendInboxResponse(
      updatedTask,
      { success: result.success, content: cleanContent, error: errorStr },
      { inboxProviderId: ws.inboxProviderId, workspaceId: ws.id }
    )
    responseSent = responseMessageId !== null

    await db
      .update(mothershipInboxTask)
      .set({
        status: finalStatus,
        resultSummary: cleanContent?.substring(0, 200) || null,
        errorMessage: errorStr || null,
        completedAt: new Date(),
        ...(responseMessageId ? { responseMessageId } : {}),
      })
      .where(eq(mothershipInboxTask.id, taskId))

    if (chatId) {
      chatPubSub.publishStatusChanged({
        workspaceId: ws.id,
        chatId,
        type: 'completed',
        streamId: userMessageId,
      })
    }

    logger.info('Inbox task execution complete', { taskId, status: finalStatus })
  } catch (error) {
    logger.error('Inbox task execution failed', {
      taskId,
      error: getErrorMessage(error, 'Unknown error'),
    })

    await markTaskFailed(taskId, getErrorMessage(error, 'Execution failed'))

    if (!responseSent) {
      try {
        await sendInboxResponse(
          { ...inboxTask, chatId },
          {
            success: false,
            content: '',
            error: getErrorMessage(error, 'Execution failed'),
          },
          { inboxProviderId: ws.inboxProviderId, workspaceId: ws.id }
        )
      } catch (emailError) {
        logger.error('Failed to send error email', { taskId, emailError })
      }
    }
  }
}

/** Any run not recorded as having no caller (`runHasNoCaller`), one that recorded nothing included. */
const RUN_HAD_CALLER = sql`(${copilotRuns.requestContext}->'secretAuthority' @> '{"secretActorUserId": null, "userIsActing": false}'::jsonb) IS NOT TRUE`

/**
 * The chat a task continues, only when it is a live chat in the task's workspace that belongs to
 * this actor. An external sender runs as the workspace owner, so owning the chat is not enough: an
 * external run continues only a chat marked as external, and a member only one of their own. The mark
 * does not say which sender started the chat, so one holding another sender's mail is refused too.
 * Nor does an external run continue a chat its owner has since used: those turns had their access.
 * Any other chat is dropped and the run starts a fresh one.
 */
async function resolveContinuedChatId(
  inboxTask: Pick<InboxTask, 'id' | 'workspaceId' | 'chatId' | 'fromEmail'>,
  actor: InboxExecutionActor
): Promise<string | null> {
  if (!inboxTask.chatId) return null

  const external = actor.secretActorUserId === null
  const [chat] = await db
    .select({ id: copilotChats.id, standIn: standInSelection })
    .from(copilotChats)
    .where(
      and(
        eq(copilotChats.id, inboxTask.chatId),
        eq(copilotChats.workspaceId, inboxTask.workspaceId),
        eq(copilotChats.userId, actor.executionUserId),
        isNull(copilotChats.deletedAt),
        notExists(
          db
            .select({ id: mothershipInboxTask.id })
            .from(mothershipInboxTask)
            .where(
              and(
                eq(mothershipInboxTask.chatId, copilotChats.id),
                ne(mothershipInboxTask.fromEmail, inboxTask.fromEmail)
              )
            )
        ),
        external
          ? notExists(
              db
                .select({ id: copilotRuns.id })
                .from(copilotRuns)
                .where(and(eq(copilotRuns.chatId, copilotChats.id), RUN_HAD_CALLER))
            )
          : undefined
      )
    )
    .limit(1)
  if (chat && chat.standIn === external) return chat.id

  logger.warn("Dropping inbox task chat that is not the sender's live chat in this workspace", {
    taskId: inboxTask.id,
    chatId: inboxTask.chatId,
    workspaceId: inboxTask.workspaceId,
  })
  return null
}

/**
 * Resolve the execution and raw-secret actors independently. Workspace members
 * whose address the provider authenticated execute and mount secrets as
 * themselves; any other admitted sender is external. The webhook already rejects
 * unauthenticated senders, so the verdict check here is defense in depth: a task
 * without it never runs as the member its From names. External senders retain
 * the existing owner execution fallback but receive no raw-secret actor.
 *
 * The owner fallback exists because billing attribution and workspace reads need
 * a real user, not because an unknown sender should act as the owner. A null
 * `secretActorUserId` is therefore the run's "no caller" signal, and callers must
 * treat it as one everywhere authority is derived — see
 * {@link inboxToolPermission}.
 */
interface InboxExecutionActor {
  executionUserId: string
  /** Null when no workspace member owns this message. */
  secretActorUserId: string | null
}

/**
 * How far an inbox run's tools may reach.
 *
 * An attributed message uses the sender's own workspace permission, which makes an
 * emailed request equivalent to that member performing it in the app — a read-only
 * member still cannot run or edit anything.
 *
 * An unattributed message resolves to the workspace owner so the run has a real
 * user for billing and workspace reads, and the owner is typically an admin. Left
 * alone, that hands an allowlisted external correspondent the owner's write
 * authority: workflow edits through `sim_cli` need the write role, and
 * `run_workflow` is gated by the headless client-fallback bar in `executeTool` —
 * it carries no catalog permission of its own. A workflow built or run through
 * either executes with
 * `enforceCredentialAccess`, resolving the owner's workspace *and personal*
 * secrets. That is the same reach `secretActorUserId: null` already refuses for a
 * direct mount, so refusing it here keeps one answer rather than two.
 *
 * Read is the ceiling rather than no permission at all because answering an
 * external correspondent from workspace context is the point of the inbox; only
 * mutation and execution are withheld. The owner's connections and personal data are
 * too, which no permission level describes: see `runHasNoCaller`.
 */
function inboxToolPermission(
  actor: InboxExecutionActor,
  workspacePermission: PermissionType | null
): PermissionType | null {
  if (actor.secretActorUserId !== null) return workspacePermission
  return workspacePermission === null ? null : 'read'
}

async function resolveInboxExecutionActor(
  sender: Pick<InboxTask, 'fromEmail' | 'senderAuthenticated'>,
  ws: { id: string; ownerId: string }
): Promise<InboxExecutionActor> {
  const [matchedUser] = sender.senderAuthenticated
    ? await db
        .select({ id: user.id })
        .from(user)
        .where(eq(foldedEmail(user.email), normalizeEmail(sender.fromEmail)))
        .orderBy(user.createdAt)
        .limit(1)
    : []

  if (matchedUser) {
    const permission = await getUserEntityPermissions(matchedUser.id, 'workspace', ws.id)
    if (permission !== null) {
      return { executionUserId: matchedUser.id, secretActorUserId: matchedUser.id }
    }
  }

  return { executionUserId: ws.ownerId, secretActorUserId: null }
}

/**
 * Persist the user message and assistant response to the copilot chat.
 * This is necessary because the orchestrator doesn't persist messages —
 * in the interactive UI flow, the client store handles persistence.
 * For background execution, we write directly to the DB.
 */
async function persistChatMessages(
  chatId: string,
  workspaceId: string,
  userMessageId: string,
  userContent: string,
  result: OrchestratorResult,
  storedAttachments: PersistedFileAttachment[] = []
): Promise<void> {
  try {
    const userMessage = buildPersistedUserMessage({
      id: userMessageId,
      content: userContent,
      fileAttachments: storedAttachments.length > 0 ? storedAttachments : undefined,
    })

    const assistantMessage = buildPersistedAssistantMessage(result)

    // Best-effort: the email response is the primary deliverable, so a failure
    // here is logged (in the catch below) rather than failing the task.
    await persistCopilotChatTurn(chatId, [userMessage, assistantMessage], { workspaceId })
  } catch (err) {
    logger.error('Failed to persist chat messages', {
      chatId,
      error: getErrorMessage(err, 'Unknown error'),
    })
  }
}

function stripThinkingTags(text: string): string {
  return text
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/<\/?thinking[^>]*>/gi, '')
    .trim()
}

async function markTaskFailed(taskId: string, errorMessage: string): Promise<void> {
  await db
    .update(mothershipInboxTask)
    .set({
      status: 'failed',
      errorMessage,
      completedAt: new Date(),
    })
    .where(eq(mothershipInboxTask.id, taskId))
}
