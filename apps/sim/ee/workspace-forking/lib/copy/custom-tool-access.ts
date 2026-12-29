import { customTools } from '@sim/db/schema'
import { truncateAtCodePoint } from '@sim/utils/string'
import { and, eq, inArray } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import {
  CAPABILITY_RULES,
  capabilityDeniedBy,
  capabilityRefusal,
} from '@/lib/permission-groups/capabilities'
import { PermissionGroupCapabilityError } from '@/lib/permission-groups/capability-error'
import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

const MAX_NAMED_TOOLS = 10
const MAX_NAME_CHARS = 80

interface CustomToolCopyParams {
  executor: DbOrTx
  toolIds: string[]
  sourceWorkspaceId: string
  /** The receiving workspace, or the organization a fork that does not exist yet will belong to. */
  target: { workspaceId: string } | { newWorkspaceOrganizationId: string | null }
  userId: string
  /** Whether `userId` is the person acting, so their access grants count. */
  userHoldsGrants: boolean
}

/**
 * Refuses a copy of custom tools, naming them, when the group governing either side withholds
 * them: a copy reads the source's library and adds to the target's.
 */
export async function assertCustomToolCopyAllowed(params: CustomToolCopyParams): Promise<void> {
  const { executor, toolIds, sourceWorkspaceId, target, userId, userHoldsGrants } = params
  if (toolIds.length === 0) return

  const inWorkspace = (workspaceId: string) =>
    resolvePermissionGroupConfig(
      userId,
      workspaceId,
      undefined,
      { grants: userHoldsGrants },
      executor
    )
  const sourceConfig = await inWorkspace(sourceWorkspaceId)
  let withheld = capabilityDeniedBy('custom_tools.use', sourceConfig)
  if (!withheld) {
    const targetConfig =
      'workspaceId' in target
        ? await inWorkspace(target.workspaceId)
        : target.newWorkspaceOrganizationId &&
          (await getUserPermissionConfigForOrganization(
            target.newWorkspaceOrganizationId,
            userHoldsGrants ? userId : null,
            executor
          ))
    withheld = capabilityDeniedBy('custom_tools.use', targetConfig || null)
  }
  if (!withheld) return

  const tools = await executor
    .select({ title: customTools.title })
    .from(customTools)
    .where(and(inArray(customTools.id, toolIds), eq(customTools.workspaceId, sourceWorkspaceId)))
    .orderBy(customTools.title)
  if (tools.length === 0) return

  const names = tools
    .slice(0, MAX_NAMED_TOOLS)
    .map(({ title }) => truncateAtCodePoint(title, MAX_NAME_CHARS))
  if (tools.length > names.length) names.push(`${tools.length - names.length} more`)
  throw new PermissionGroupCapabilityError(
    'custom_tools.use',
    CAPABILITY_RULES['custom_tools.use'].detailCode,
    `${capabilityRefusal('custom_tools.use')}, so these custom tools cannot be copied: ${names.join(', ')}`
  )
}
