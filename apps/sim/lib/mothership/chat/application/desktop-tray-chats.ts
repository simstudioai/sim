import { db } from '@sim/db'
import { copilotChats } from '@sim/db/schema'
import { and, inArray, isNotNull } from 'drizzle-orm'
import type { DesktopTrayChat } from '@/lib/api/contracts/mothership-chats'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { PrincipalKindAuthorizationError } from '@/lib/core/application/workspace-authorization'
import { listOrganizationChats } from '@/lib/mothership/chat/organization-chats'
import { resolveSessionOrganizationLanding } from '@/lib/organizations/surface'

/** The most chats a released tray menu shows. */
const DESKTOP_TRAY_CHAT_LIMIT = 30

/**
 * The Recent chats of desktop shells older than the organization-surface tray, which read
 * `GET /api/copilot/chats`: the viewer's landing organization chat list, most recent first, of
 * only the chats that belong to a workspace (chosen before the limit, so organization chats never
 * crowd them out), because those shells open a chat at `/workspace/<id>/chat/<id>` (which
 * redirects to the chat in its organization) and drop any chat without one. Delete it with its
 * route once `MIN_DESKTOP_VERSION` reaches that tray's release.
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
    const organizationId = await resolveSessionOrganizationLanding(principal)
    if (!organizationId) return []
    const chats = await listOrganizationChats.execute({
      principal,
      input: {
        organizationId,
        scope: 'active',
        limit: DESKTOP_TRAY_CHAT_LIMIT,
        workspaceChatsOnly: true,
      },
    })
    if (chats.length === 0) return []
    const workspaceRows = await db
      .select({ id: copilotChats.id, workspaceId: copilotChats.workspaceId })
      .from(copilotChats)
      .where(
        and(
          inArray(
            copilotChats.id,
            chats.map((chat) => chat.id)
          ),
          isNotNull(copilotChats.workspaceId)
        )
      )
    const workspaceByChat = new Map(workspaceRows.map((row) => [row.id, row.workspaceId]))
    return chats.flatMap((chat) => {
      const workspaceId = workspaceByChat.get(chat.id)
      if (!workspaceId) return []
      return [
        {
          id: chat.id,
          title: chat.title,
          workspaceId,
          activeStreamId: chat.activeStreamId,
          lastSeenAt: chat.lastSeenAt,
          updatedAt: chat.updatedAt,
        },
      ]
    })
  },
}
