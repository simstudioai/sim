import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import { resolveWorkspaceConfigsForUser } from '@/lib/workspaces/application/permission-configs'
import { listPersonalKeyWorkspaceCandidates } from '@/lib/workspaces/public-queries'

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
