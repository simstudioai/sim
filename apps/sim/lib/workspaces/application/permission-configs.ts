import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import {
  mergeEnvAllowlist,
  resolveUserPermissionConfigsForWorkspaces,
} from '@/lib/permission-groups/resolve.server'

/**
 * The permission-group config governing `userId` in each workspace, resolved per organization in a
 * fixed number of reads, as `resolvePermissionGroupConfig` resolves one workspace's.
 */
export async function resolveWorkspaceConfigsForUser(
  userId: string,
  workspaces: readonly { id: string; organizationId: string | null }[],
  grants: boolean
): Promise<Map<string, PermissionGroupConfig | null>> {
  const byOrganization = new Map<string, string[]>()
  const configs = new Map<string, PermissionGroupConfig | null>()
  for (const { id, organizationId } of workspaces) {
    if (!organizationId) {
      configs.set(id, mergeEnvAllowlist(null))
      continue
    }
    const ids = byOrganization.get(organizationId)
    if (ids) ids.push(id)
    else byOrganization.set(organizationId, [id])
  }
  const resolved = await Promise.all(
    [...byOrganization].map(([organizationId, workspaceIds]) =>
      resolveUserPermissionConfigsForWorkspaces(userId, organizationId, workspaceIds, { grants })
    )
  )
  for (const organizationConfigs of resolved) {
    for (const [id, config] of organizationConfigs) configs.set(id, config)
  }
  return configs
}
