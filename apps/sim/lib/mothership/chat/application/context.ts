import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats } from '@sim/db/schema'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { getActivelyBannedUserIds } from '@/lib/auth/ban'
import type { WorkspaceAuthorizationContext } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { chatEffortSelection, conversationModeSelection } from '@/lib/mothership/chat/intent'
import { isConversation } from '@/lib/mothership/chat/kind'
import { authorizeChatWorkflowRead, isChatModeAvailable } from '@/lib/mothership/chat/lifecycle'
import { standInSelection } from '@/lib/mothership/chat/stand-in'
import { isSubjectReadable } from '@/lib/mothership/chat/subject'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

export type ChatOwnerContext =
  | (WorkspaceAuthorizationContext & { organizationId?: undefined })
  | { organizationId: string; workspaceId?: undefined; workspaceOrganizationId?: undefined }

/** Workspace tasks never inherit organization Assistant ownership. */
export async function resolveOwnedWorkspaceChatContext(principal: Principal, chatId: string) {
  const context = await resolveOwnedChatContext(principal, chatId)
  if (!context.workspaceId) throw new OrchestrationError('not_found', 'Chat not found')
  return context
}

export interface OwnedChatContextOptions {
  /**
   * Resolves the chat for an owner whose account is blocked, or who may no longer read what it is
   * about. Only Stop sets it: halting the owner's existing work is never harmful, so it stays
   * available after access is withheld.
   */
  allowWithheld?: boolean
  /**
   * Refuses a chat whose turns run for someone other than its owner, such as an outside inbox
   * sender. Anything that answers with the owner's own data sets it: the worker's principal always
   * names the owner and counts as acting, so only the chat's record tells the two apart.
   */
  refuseStandIn?: boolean
}

export async function resolveOwnedChatContext(
  principal: Principal,
  chatId: string,
  options: OwnedChatContextOptions = {}
) {
  const [chat] = await db
    .select({
      userId: copilotChats.userId,
      workspaceId: copilotChats.workspaceId,
      organizationId: copilotChats.organizationId,
      workflowId: copilotChats.workflowId,
      type: copilotChats.type,
      mode: conversationModeSelection,
      effort: chatEffortSelection,
      memorySpaceId: copilotChats.memorySpaceId,
      standIn: standInSelection,
      mark: sql<unknown>`${copilotChats.config}->'meeting'`,
    })
    .from(copilotChats)
    .where(and(eq(copilotChats.id, chatId), isNull(copilotChats.deletedAt)))
    .limit(1)
  if (
    !chat ||
    (chat.workspaceId && chat.organizationId) ||
    (!chat.workspaceId && !chat.organizationId && !chat.workflowId) ||
    chat.userId !== resolvePrincipalSubjectUserId(principal) ||
    (chat.organizationId && !isConversation(chat.type))
  ) {
    throw new OrchestrationError('not_found', 'Chat not found')
  }
  if (!options.allowWithheld && (await getActivelyBannedUserIds([chat.userId])).length > 0) {
    throw new OrchestrationError('forbidden', 'User account is suspended')
  }
  if (!options.allowWithheld && !(await isSubjectReadable({ ...chat, id: chatId }))) {
    throw new OrchestrationError('not_found', 'Chat not found')
  }
  if (options.refuseStandIn && chat.standIn) {
    throw new OrchestrationError(
      'forbidden',
      "The owner's other chats and memory are unavailable in a chat that runs for someone else"
    )
  }
  const owner: ChatOwnerContext = chat.organizationId
    ? { organizationId: chat.organizationId }
    : {
        ...(await resolveActiveWorkspaceApplicationContext(
          await resolveChatWorkspaceId(chatId, chat)
        )),
        organizationId: undefined,
      }
  return {
    ...owner,
    chatId,
    userId: chat.userId,
    workflowId: chat.workflowId,
    type: chat.type,
    mode: chat.mode,
    /** The effort the owner picked for this chat, or null while it follows the default. */
    effort: chat.effort,
    memorySpaceId: chat.memorySpaceId ?? null,
    /** What the chat is about, if it is about a meeting; see `chatPolicyOf`. */
    mark: chat.mark,
  }
}

/**
 * A workflow chat row from before chats carried a workspace is scoped by its workflow's, while
 * its owner may still read that workflow.
 */
async function resolveChatWorkspaceId(
  chatId: string,
  chat: { userId: string; workspaceId: string | null; workflowId: string | null }
): Promise<string> {
  if (chat.workspaceId) return chat.workspaceId
  const workflow = chat.workflowId
    ? await authorizeChatWorkflowRead(chatId, chat.userId, chat.workflowId)
    : null
  if (!workflow?.workspaceId) throw new OrchestrationError('not_found', 'Chat not found')
  return workflow.workspaceId
}

/**
 * Refuses a chat its owner may no longer read, as the chat detail read does: a workflow chat
 * whose workflow they cannot read, or a workspace Plan chat while Plan mode is off for them.
 */
export async function requireOwnedChatReadable(
  context: Awaited<ReturnType<typeof resolveOwnedChatContext>>
) {
  if (
    (context.workflowId &&
      !(await authorizeChatWorkflowRead(context.chatId, context.userId, context.workflowId))) ||
    !(await isChatModeAvailable(context, context.userId))
  )
    throw new OrchestrationError('not_found', 'Chat not found')
}
