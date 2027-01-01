import { compareStrings, truncateAtCodePoint } from '@sim/utils/string'
import type { DbOrTx } from '@/lib/db/types'
import { CAPABILITY_RULES, capabilityRefusal } from '@/lib/permission-groups/capabilities'
import { isCapabilityRefused } from '@/lib/permission-groups/capability-assertions'
import { PermissionGroupCapabilityError } from '@/lib/permission-groups/capability-error'
import { resolvePermissionGroupAccess } from '@/lib/permission-groups/config-scope.server'
import { getUserPermissionAccessForOrganization } from '@/lib/permission-groups/resolve.server'
import { loadForkCopyableResourceLabels } from '@/lib/workflows/references/resources'

const MAX_NAMED_TOOLS = 10
const MAX_NAME_CHARS = 80

interface CustomToolCopyParams {
  executor: DbOrTx
  toolIds: string[]
  sourceWorkspaceId: string
  /**
   * The receiving workspace, or the organization of one a fork is creating: an exemption noted
   * against a workspace that is not committed yet could not be recorded.
   */
  target: { workspaceId: string } | { newWorkspaceOrganizationId: string | null }
  userId: string
  /** Whether `userId` is the person acting, so their access grants count. */
  userHoldsGrants: boolean
}

async function isCustomToolCopyRefused(params: CustomToolCopyParams): Promise<boolean> {
  const { executor, sourceWorkspaceId, target, userId, userHoldsGrants } = params
  const refusedIn = async (workspaceId: string) =>
    isCapabilityRefused(
      'custom_tools.use',
      await resolvePermissionGroupAccess(
        userId,
        workspaceId,
        undefined,
        { grants: userHoldsGrants },
        executor
      )
    )
  if (await refusedIn(sourceWorkspaceId)) return true
  if ('workspaceId' in target) return refusedIn(target.workspaceId)
  if (!target.newWorkspaceOrganizationId) return false
  return isCapabilityRefused(
    'custom_tools.use',
    await getUserPermissionAccessForOrganization(
      target.newWorkspaceOrganizationId,
      userHoldsGrants ? userId : null,
      executor
    )
  )
}

/**
 * Refuses a copy of custom tools, naming them, when the group governing either side withholds
 * them: a copy reads the source's library and adds to the target's.
 */
export async function assertCustomToolCopyAllowed(params: CustomToolCopyParams): Promise<void> {
  const { executor, toolIds, sourceWorkspaceId } = params
  if (toolIds.length === 0 || !(await isCustomToolCopyRefused(params))) return

  const labels = await loadForkCopyableResourceLabels(executor, sourceWorkspaceId, {
    'custom-tool': toolIds,
  })
  if (labels.size === 0) return
  const names = [...labels.values()]
    .map(({ label }) => truncateAtCodePoint(label, MAX_NAME_CHARS))
    .sort(compareStrings)
  const listed = names.slice(0, MAX_NAMED_TOOLS)
  if (names.length > listed.length) listed.push(`and ${names.length - listed.length} more`)
  throw new PermissionGroupCapabilityError(
    'custom_tools.use',
    CAPABILITY_RULES['custom_tools.use'].detailCode,
    `${capabilityRefusal('custom_tools.use')}, so these custom tools cannot be copied: ${listed.join(', ')}. Leave them out, map them to existing tools if this is a sync, or ask an organization admin for access.`
  )
}
