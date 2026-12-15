import { db } from '@sim/db'
import { copilotChats } from '@sim/db/schema'
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { DesktopTrayChat } from '@/lib/api/contracts/mothership-chats'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import { PrincipalKindAuthorizationError } from '@/lib/core/application/workspace-authorization'
import { isChatEnabled } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { listOpenableChatWorkspaceIds } from '@/lib/mothership/chat/list-mothership-chats'
import { listOrganizationChats } from '@/lib/mothership/chat/organization-chats'
import { reconcileChatStreamMarkers } from '@/lib/mothership/chat/stream-liveness'
import { getViewerOrganizationId } from '@/lib/organizations/membership-read'

/** The most chats a released tray menu shows. */
const DESKTOP_TRAY_CHAT_LIMIT = 30

/**
 * The Recent chats of desktop shells older than the organization-surface tray, which read
 * `GET /api/copilot/chats`: the viewer's chats on workspaces they can open, most recent first,
 * authorized as their landing organization's chat list. Only workspace chats, because those shells
 * open a chat at `/workspace/<id>/chat/<id>` (which redirects to the chat in its organization) and
 * drop any chat without one. Delete it with its route once `MIN_DESKTOP_VERSION` reaches that
 * tray's release.
 */
export const listDesktopTrayChats: OperationUseCase<
  typeof listOrganizationChats.operation,
  Record<string, never>,
  DesktopTrayChat[]
> = {
  operation: listOrganizationChats.operation,
  async execute({ principal }) {
    if (principal.kind !== 'session') {
      throw new PrincipalKindAuthorizationError(principal.kind, listOrganizationChats.operation.id)
    }
    if (!isChatEnabled) throw new OrchestrationError('not_found', 'Chat is unavailable')
    const organizationId = await getViewerOrganizationId(principal.userId)
    if (!organizationId) return []
    const { userId } = await authorizeOrganizationOperation(
      principal,
      listOrganizationChats.operation,
      { organizationId }
    )
    const workspaceIds = await listOpenableChatWorkspaceIds(userId)
    if (workspaceIds.size === 0) return []
    const chats = await db
      .select({
        id: copilotChats.id,
        title: copilotChats.title,
        workspaceId: copilotChats.workspaceId,
        streamId: copilotChats.conversationId,
        lastSeenAt: copilotChats.lastSeenAt,
        updatedAt: copilotChats.updatedAt,
      })
      .from(copilotChats)
      .where(
        and(
          eq(copilotChats.userId, userId),
          inArray(copilotChats.workspaceId, [...workspaceIds]),
          eq(copilotChats.type, 'mothership'),
          sql`${copilotChats.config}->'benchmark' IS NULL`,
          isNull(copilotChats.deletedAt)
        )
      )
      .orderBy(desc(copilotChats.pinned), desc(copilotChats.updatedAt), desc(copilotChats.id))
      .limit(DESKTOP_TRAY_CHAT_LIMIT)
    const streamMarkers = await reconcileChatStreamMarkers(
      chats.map((chat) => ({ chatId: chat.id, streamId: chat.streamId })),
      { repairVerifiedStaleMarkers: true }
    )
    return chats.flatMap((chat) =>
      chat.workspaceId
        ? [
            {
              id: chat.id,
              title: chat.title,
              workspaceId: chat.workspaceId,
              activeStreamId: streamMarkers.get(chat.id)?.streamId ?? null,
              lastSeenAt: chat.lastSeenAt ? chat.lastSeenAt.toISOString() : null,
              updatedAt: chat.updatedAt.toISOString(),
            },
          ]
        : []
    )
  },
}
