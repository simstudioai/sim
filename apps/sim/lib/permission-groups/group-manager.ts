import { db } from '@sim/db'
import { permissionGroup, permissionGroupWorkspace, project, workspace } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import type { SearchSourceAudience } from '@/lib/api/contracts/knowledge/search-integrations'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import type { LiveSearchProviderId } from '@/lib/knowledge/search/live-provider-catalog'
import { allowlistDenies } from '@/lib/permission-groups/capabilities'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  parsePermissionGroupConfig,
  type PermissionGroupConfig,
  type PermissionGroupConfigKey,
  sameSetting,
} from '@/lib/permission-groups/fields'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import { resolveAvailableAgentDefaultModel } from '@/lib/permission-groups/model-access.server'
import {
  lockPermissionGroupRegime,
  withPermissionGroupMutation,
} from '@/lib/permission-groups/mutation'
import {
  findWorkspacesNotInOrganization,
  getGroupWorkspaces,
  loadGroupInOrganization,
} from '@/lib/permission-groups/repository'
import { resolveDefaultGroup } from '@/lib/permission-groups/resolve.server'
import { withSearchSourceAllowed } from '@/lib/permission-groups/search-sources'

export interface PermissionGroupChanges {
  name?: string
  description?: string | null
  config?: Partial<PermissionGroupConfig>
  /** What the settings in `config` were when the edit began; the save is refused if one moved. */
  configBase?: Partial<PermissionGroupConfig>
  isDefault?: boolean
  workspaceIds?: string[]
}

/**
 * Refuses an edit made from a value someone else has since replaced. A list is saved whole, so
 * writing one edited from an older copy would undo the other change.
 */
function assertConfigUnmoved(
  stored: PermissionGroupConfig,
  { config = {}, configBase = {} }: PermissionGroupChanges
) {
  const moved = (Object.keys(configBase) as PermissionGroupConfigKey[]).some(
    (key) =>
      key in config &&
      !sameSetting(stored[key], configBase[key]) &&
      !sameSetting(stored[key], config[key])
  )
  if (moved)
    throw new OrchestrationError(
      'conflict',
      'Someone else changed these settings after you opened this page. Reload it, then make your change again.'
    )
}

export async function requirePermissionGroup(
  organizationId: string,
  groupId: string,
  executor: DbOrTx = db
) {
  const group = await loadGroupInOrganization(groupId, organizationId, executor)
  if (!group) throw new OrchestrationError('not_found', 'Permission group not found')
  return group
}

async function validateWorkspaces(
  organizationId: string,
  workspaceIds: string[],
  executor: DbOrTx
) {
  if ((await findWorkspacesNotInOrganization(workspaceIds, organizationId, executor)).length)
    throw new OrchestrationError(
      'validation',
      'One or more selected workspaces do not belong to this organization'
    )
}

async function validateProjectRestrictions(
  organizationId: string,
  ids: string[] | undefined,
  tx: DbOrTx
) {
  if (!ids?.length) return
  const projects = await tx
    .select({ id: project.id })
    .from(project)
    .where(and(eq(project.organizationId, organizationId), inArray(project.id, ids)))
  if (projects.length !== new Set(ids).size)
    throw new OrchestrationError(
      'validation',
      'A restricted Project does not belong to this organization'
    )
}

async function assertAvailableName(
  organizationId: string,
  name: string,
  executor: DbOrTx,
  groupId?: string
) {
  const [existing] = await executor
    .select({ id: permissionGroup.id })
    .from(permissionGroup)
    .where(and(eq(permissionGroup.organizationId, organizationId), eq(permissionGroup.name, name)))
    .limit(1)
  if (existing && existing.id !== groupId)
    throw new OrchestrationError('conflict', 'A permission group with this name already exists')
}

async function demoteDefault(organizationId: string, now: Date, tx: DbOrTx) {
  await tx
    .update(permissionGroup)
    .set({ isDefault: false, updatedAt: now })
    .where(
      and(eq(permissionGroup.organizationId, organizationId), eq(permissionGroup.isDefault, true))
    )
}

/**
 * Names the group that already lists one of these workspaces. The unique index on
 * `permission_group_workspace(workspace_id)` enforces the rule; this says which group to change.
 */
async function assertWorkspacesUnclaimed(
  organizationId: string,
  groupId: string,
  workspaceIds: string[],
  tx: DbOrTx
) {
  if (workspaceIds.length === 0) return
  const [claimed] = await tx
    .select({ groupName: permissionGroup.name, workspaceName: workspace.name })
    .from(permissionGroupWorkspace)
    .innerJoin(permissionGroup, eq(permissionGroupWorkspace.permissionGroupId, permissionGroup.id))
    .innerJoin(workspace, eq(permissionGroupWorkspace.workspaceId, workspace.id))
    .where(
      and(
        eq(permissionGroup.organizationId, organizationId),
        ne(permissionGroup.id, groupId),
        inArray(permissionGroupWorkspace.workspaceId, workspaceIds)
      )
    )
    .orderBy(asc(workspace.name))
    .limit(1)
  if (claimed)
    throw new OrchestrationError(
      'conflict',
      `"${claimed.workspaceName}" is already in the group "${claimed.groupName}". Remove it from that group first.`
    )
}

function validateAgentDefault(config: PermissionGroupConfig) {
  if (config.defaultAgentModel && !resolveAvailableAgentDefaultModel(config)) {
    throw new OrchestrationError('validation', 'Agent default must be an available, allowed model')
  }
}

/**
 * Lists workspaces on a group. A workspace detached from another organization keeps its listing
 * there, so that group governs it again if it returns; listing it here ends that.
 */
async function insertWorkspaceLinks(
  organizationId: string,
  groupId: string,
  workspaceIds: string[],
  now: Date,
  tx: DbOrTx
) {
  if (workspaceIds.length === 0) return
  await tx
    .delete(permissionGroupWorkspace)
    .where(
      and(
        inArray(permissionGroupWorkspace.workspaceId, workspaceIds),
        ne(permissionGroupWorkspace.organizationId, organizationId)
      )
    )
  await tx.insert(permissionGroupWorkspace).values(
    workspaceIds.map((workspaceId) => ({
      id: generateId(),
      permissionGroupId: groupId,
      organizationId,
      workspaceId,
      createdAt: now,
    }))
  )
}

/**
 * Has a permission group of the organization govern a workspace created in this transaction, which
 * no other group targets yet. The default group already governs every workspace and is refused.
 */
export async function linkNewWorkspaceToPermissionGroup(
  tx: DbTransaction,
  {
    organizationId,
    groupId,
    workspaceId,
  }: { organizationId: string; groupId: string; workspaceId: string }
): Promise<void> {
  await lockPermissionGroupRegime(tx, organizationId)
  const group = await loadGroupInOrganization(groupId, organizationId, tx)
  if (!group)
    throw new OrchestrationError('validation', 'The permission group is not in this organization')
  if (group.isDefault)
    throw new OrchestrationError(
      'validation',
      'The default group governs all workspaces and cannot target specific workspaces'
    )
  await insertWorkspaceLinks(organizationId, groupId, [workspaceId], new Date(), tx)
}

export async function createPermissionGroupRecord(
  organizationId: string,
  actorUserId: string,
  input: PermissionGroupChanges & { name: string }
) {
  const isDefault = input.isDefault === true
  const workspaceIds = [...new Set(input.workspaceIds ?? [])]
  if (isDefault && workspaceIds.length)
    throw new OrchestrationError(
      'validation',
      'The default group governs all workspaces and cannot target specific workspaces'
    )
  if (!isDefault && !input.workspaceIds)
    throw new OrchestrationError(
      'validation',
      'Select the workspaces the group targets, or an empty list for a group that targets none'
    )
  const config = { ...DEFAULT_PERMISSION_GROUP_CONFIG, ...input.config }
  validateAgentDefault(config)
  return withPermissionGroupMutation(organizationId, async (tx) => {
    await validateProjectRestrictions(
      organizationId,
      input.config?.deniedPartialAccessProjectIssues,
      tx
    )
    await validateWorkspaces(organizationId, workspaceIds, tx)
    await assertAvailableName(organizationId, input.name, tx)
    const now = new Date()
    const group = {
      id: generateId(),
      organizationId,
      name: input.name,
      description: input.description || null,
      config,
      createdBy: actorUserId,
      createdAt: now,
      updatedAt: now,
      isDefault,
    }
    await assertWorkspacesUnclaimed(organizationId, group.id, workspaceIds, tx)
    if (isDefault) await demoteDefault(organizationId, now, tx)
    await tx.insert(permissionGroup).values(group)
    await insertWorkspaceLinks(organizationId, group.id, workspaceIds, now, tx)
    return { ...group, workspaceIds }
  })
}

export async function updatePermissionGroupRecord(
  organizationId: string,
  groupId: string,
  updates: PermissionGroupChanges
) {
  return withPermissionGroupMutation(organizationId, async (tx) => {
    await validateProjectRestrictions(
      organizationId,
      updates.config?.deniedPartialAccessProjectIssues,
      tx
    )
    const group = await requirePermissionGroup(organizationId, groupId, tx)
    const storedConfig = parsePermissionGroupConfig(group.config)
    assertConfigUnmoved(storedConfig, updates)
    if (updates.name !== undefined)
      await assertAvailableName(organizationId, updates.name, tx, groupId)
    const isDefault = updates.isDefault ?? group.isDefault
    if (isDefault && updates.workspaceIds?.length)
      throw new OrchestrationError(
        'validation',
        'The default group governs all workspaces and cannot target specific workspaces'
      )
    const demotingToInert =
      group.isDefault && updates.isDefault === false && updates.workspaceIds === undefined
    const scopeProvided =
      demotingToInert || updates.workspaceIds !== undefined || updates.isDefault === true
    const workspaceIds =
      isDefault || demotingToInert
        ? []
        : updates.workspaceIds !== undefined
          ? [...new Set(updates.workspaceIds)]
          : (await getGroupWorkspaces(groupId, tx)).map((workspace) => workspace.id)
    if (updates.workspaceIds !== undefined)
      await validateWorkspaces(organizationId, workspaceIds, tx)
    if (scopeProvided) await assertWorkspacesUnclaimed(organizationId, groupId, workspaceIds, tx)
    const now = new Date()
    if (updates.isDefault === true) await demoteDefault(organizationId, now, tx)
    const config = { ...storedConfig, ...updates.config }
    validateAgentDefault(config)
    const [updated] = await tx
      .update(permissionGroup)
      .set({
        ...(updates.name !== undefined && { name: updates.name }),
        ...(updates.description !== undefined && { description: updates.description }),
        ...(updates.isDefault !== undefined && { isDefault: updates.isDefault }),
        ...(updates.config !== undefined && { config }),
        updatedAt: now,
      })
      .where(
        and(eq(permissionGroup.id, groupId), eq(permissionGroup.organizationId, organizationId))
      )
      .returning()
    if (!updated) throw new OrchestrationError('not_found', 'Permission group not found')
    let previousWorkspaceIds = workspaceIds
    if (scopeProvided) {
      const unlinked = await tx
        .delete(permissionGroupWorkspace)
        .where(eq(permissionGroupWorkspace.permissionGroupId, groupId))
        .returning({ workspaceId: permissionGroupWorkspace.workspaceId })
      previousWorkspaceIds = unlinked.map((link) => link.workspaceId)
      await insertWorkspaceLinks(organizationId, groupId, workspaceIds, now, tx)
    }
    return {
      group: { ...updated, config: parsePermissionGroupConfig(updated.config), workspaceIds },
      previous: {
        ...group,
        config: storedConfig,
        workspaceIds: previousWorkspaceIds,
      },
    }
  })
}

/**
 * Lets everyone use one Sim Search source, or only people with a grant, in the default group's
 * list. Runs in the caller's transaction, so the source is never approved with the wrong audience.
 * That transaction must already hold the organization mutation lock, as every other edit of a
 * group's config does; the permission-group lock taken here must be its last advisory lock.
 * Returns `null` when nothing changed.
 */
export async function setDefaultGroupSearchSource(
  tx: DbTransaction,
  organizationId: string,
  source: LiveSearchProviderId,
  audience: SearchSourceAudience
) {
  /** Only a limit needs permission groups to be active: opening a source gives what already holds without them. */
  if (audience === 'granted') await lockPermissionGroupRegime(tx, organizationId)
  else await acquirePermissionGroupOrgLock(tx, organizationId, { lockTimeoutAlreadyBounded: true })
  const group = await resolveDefaultGroup(organizationId, tx)
  if (!group) {
    if (audience === 'everyone') return null
    throw new OrchestrationError(
      'validation',
      'Set up a default permission group before limiting a source to people with a grant'
    )
  }
  const current = group.config.allowedSearchSources
  const withheld = allowlistDenies(current, source)
  if (withheld === (audience === 'granted')) return null
  const config: PermissionGroupConfig = {
    ...group.config,
    allowedSearchSources: withSearchSourceAllowed(current, source, audience === 'everyone'),
  }
  await tx
    .update(permissionGroup)
    .set({ config, updatedAt: new Date() })
    .where(
      and(
        eq(permissionGroup.id, group.permissionGroupId),
        eq(permissionGroup.organizationId, organizationId)
      )
    )
  return { id: group.permissionGroupId, name: group.groupName, previous: group.config, config }
}

export async function deletePermissionGroupRecord(organizationId: string, groupId: string) {
  return withPermissionGroupMutation(organizationId, async (tx) => {
    const group = await requirePermissionGroup(organizationId, groupId, tx)
    const workspaces = await getGroupWorkspaces(groupId, tx)
    await tx
      .delete(permissionGroup)
      .where(
        and(eq(permissionGroup.id, groupId), eq(permissionGroup.organizationId, organizationId))
      )
    return { ...group, workspaceIds: workspaces.map((workspace) => workspace.id) }
  })
}
