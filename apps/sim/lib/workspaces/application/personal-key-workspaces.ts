import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import {
  mergeEnvAllowlist,
  resolveUserPermissionConfigsForWorkspaces,
} from '@/lib/permission-groups/resolve.server'
import { listPersonalKeyWorkspaceCandidates } from '@/lib/workspaces/public-queries'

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

/**
 * Whether a personal key of `userId`'s may call the General API in at least one workspace they can
 * reach: the workspace allows personal keys and its group, with the person's grants, does not
 * withhold `personal_api_key.use`. The same two checks refuse the key when it is used, so the
 * settings page offers a General API key only where one could work.
 */
export async function personalKeysUsableInAnyWorkspace(userId: string): Promise<boolean> {
  const candidates = await listPersonalKeyWorkspaceCandidates(userId)
  /** A personal key acts for its owner, so their grants count when it is used. */
  const configs = await resolveWorkspaceConfigsForUser(userId, candidates, true)
  return [...configs.values()].some((config) => !capabilityDeniedBy('personal_api_key.use', config))
}
