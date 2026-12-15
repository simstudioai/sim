import { getViewerOrganizationId } from '@/lib/organizations/membership-read'
import { checkWorkspaceAccess } from '@/lib/workspaces/permissions/utils'

/**
 * The organization a workspace `userId` can open renders in (their own,
 * {@link getViewerOrganizationId}), or `null` when they cannot open it. For callers that hold a
 * user id rather than a session principal (a Copilot tool's auth link, a search's
 * connect-an-account guidance); a session surface reads `readWorkspaceShell`.
 */
export async function resolveAccessibleWorkspaceShellOrganizationId(
  workspaceId: string,
  userId: string
): Promise<string | null> {
  const access = await checkWorkspaceAccess(workspaceId, userId)
  if (!access.hasAccess) return null
  return getViewerOrganizationId(userId)
}
