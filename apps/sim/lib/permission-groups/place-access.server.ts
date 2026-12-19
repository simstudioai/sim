import { db } from '@sim/db'
import type { DbOrTx } from '@/lib/db/types'
import { loadHeldAccessGrantItems } from '@/lib/permission-groups/access-grants.server'
import { resolveDefaultGroup, resolveWorkspaceGroup } from '@/lib/permission-groups/resolve.server'

/**
 * The group governing `userId` at a place, and their grant items there, read together: in a
 * workspace, the group {@link resolveWorkspaceGroup} picks; outside one, the default group. For a
 * caller that needs the parts, not only the effective config they make; the caller has
 * established that permission groups govern the organization.
 */
export function loadGroupAndGrants(
  userId: string,
  organizationId: string,
  workspaceId: string | null,
  executor: DbOrTx = db
) {
  return Promise.all([
    workspaceId
      ? resolveWorkspaceGroup(userId, organizationId, workspaceId, executor)
      : resolveDefaultGroup(organizationId, executor),
    loadHeldAccessGrantItems(
      userId,
      organizationId,
      workspaceId ? { kind: 'workspaces', workspaceIds: [workspaceId] } : { kind: 'account' },
      executor
    ),
  ])
}
