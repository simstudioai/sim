import { db } from '@sim/db'
import { accessGrantMember, user } from '@sim/db/schema'
import { and, asc, eq, gt, inArray, isNull, or } from 'drizzle-orm'
import { MAX_LISTED_ACCESS_GRANT_MEMBERS } from '@/lib/access-grants/constants'
import type { AccessGrantDirectoryGroupRef } from '@/lib/access-grants/repository'
import type { DbOrTx } from '@/lib/db/types'
import {
  type AccessGrantItemOutcome,
  applyAccessGrants,
} from '@/lib/permission-groups/access-grants'
import { loadHeldAccessGrantItems } from '@/lib/permission-groups/access-grants.server'
import { accessItemConfigKey, parseAccessItemKey } from '@/lib/permission-groups/access-items'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  type PermissionGroupConfig,
  type PermissionGroupConfigKey,
} from '@/lib/permission-groups/fields'
import {
  mergeEnvAllowlist,
  type ResolvedPermissionGroup,
  resolveDefaultGroup,
  resolveWorkspaceGroup,
  resolveWorkspaceGroups,
} from '@/lib/permission-groups/resolve.server'
import {
  type AccessRequestCatalog,
  getAccessItemState,
  type PermissionGroupAccessState,
} from '@/ee/access-requests/lib/targets'

/** A grant that changed part of a setting for the person. */
interface EffectiveAccessGrantSource {
  grantId: string
  grantName: string
  reason: string
  endsAt: Date | null
  itemKeys: string[]
}

interface EffectiveAccessSetting {
  key: PermissionGroupConfigKey
  value: PermissionGroupConfig[PermissionGroupConfigKey]
  /** `grant` when a grant changed it, `group` when the governing group decided it, else `none`. */
  source: 'group' | 'grant' | 'none'
  grants: EffectiveAccessGrantSource[]
}

export interface EffectiveAccess {
  userId: string
  workspaceId: string | null
  group: Pick<ResolvedPermissionGroup, 'permissionGroupId' | 'groupName' | 'resolution'> | null
  settings: EffectiveAccessSetting[]
  grants: {
    grantId: string
    grantName: string
    reason: string
    endsAt: Date | null
    items: { key: string; outcome: AccessGrantItemOutcome }[]
  }[]
}

/**
 * Every setting a member has at a place, and what decided it: the governing group (in a workspace,
 * the group `resolveWorkspaceGroup` picks; outside one, the default group), or each grant that
 * lifted part of it, with the grant's reason and end date. The same resolution the gates run, for
 * an organization permission groups govern.
 */
export async function readEffectiveAccess(
  organizationId: string,
  userId: string,
  workspaceId: string | null,
  executor: DbOrTx = db
): Promise<EffectiveAccess> {
  const [group, items] = await Promise.all([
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
  const applied = applyAccessGrants(group?.config ?? null, items)
  const grants = new Map<string, EffectiveAccess['grants'][number]>()
  for (const { item, outcome } of applied.outcomes) {
    const entry = grants.get(item.grantId) ?? {
      grantId: item.grantId,
      grantName: item.grantName,
      reason: item.reason,
      endsAt: item.endsAt,
      items: [],
    }
    entry.items.push({ key: item.targetKey, outcome })
    grants.set(item.grantId, entry)
  }
  const lifted = applied.outcomes.filter(({ outcome }) => outcome === 'lifted')
  return {
    userId,
    workspaceId,
    group: group
      ? {
          permissionGroupId: group.permissionGroupId,
          groupName: group.groupName,
          resolution: group.resolution,
        }
      : null,
    grants: [...grants.values()],
    settings: settingsOf(
      mergeEnvAllowlist(applied.config) ?? DEFAULT_PERMISSION_GROUP_CONFIG,
      group ? 'group' : 'none',
      lifted.map(({ item }) => item)
    ),
  }
}

function settingsOf(
  config: PermissionGroupConfig,
  base: 'group' | 'none',
  lifted: readonly {
    grantId: string
    grantName: string
    reason: string
    endsAt: Date | null
    targetKey: string
  }[]
): EffectiveAccessSetting[] {
  const sourcesByKey = new Map<PermissionGroupConfigKey, Map<string, EffectiveAccessGrantSource>>()
  for (const item of lifted) {
    const parsed = parseAccessItemKey(item.targetKey)
    if (!parsed) continue
    const configKey = accessItemConfigKey(parsed)
    const byGrant = sourcesByKey.get(configKey) ?? new Map<string, EffectiveAccessGrantSource>()
    const source = byGrant.get(item.grantId) ?? {
      grantId: item.grantId,
      grantName: item.grantName,
      reason: item.reason,
      endsAt: item.endsAt,
      itemKeys: [],
    }
    source.itemKeys.push(item.targetKey)
    byGrant.set(item.grantId, source)
    sourcesByKey.set(configKey, byGrant)
  }
  return (Object.keys(config) as PermissionGroupConfigKey[]).map((key) => {
    const grants = [...(sourcesByKey.get(key)?.values() ?? [])]
    return {
      key,
      value: config[key],
      source: grants.length > 0 ? 'grant' : base,
      grants,
    }
  })
}

export interface AccessItemHolders {
  item: string
  /** The groups that decide the item at the place, and whether each allows it. */
  groups: {
    permissionGroupId: string
    groupName: string
    resolution: ResolvedPermissionGroup['resolution']
    state: PermissionGroupAccessState
  }[]
  /** Live grants that hold the item and apply at the place, with the people they name. */
  grants: {
    grantId: string
    grantName: string
    reason: string
    endsAt: Date | null
    workspaceIds: string[]
    includedForKey: string | null
    members: { userId: string; name: string | null; email: string; endsAt: Date | null }[]
    directoryGroup: AccessGrantDirectoryGroupRef | null
  }[]
}

/**
 * Who has an item at a place, and why: the state each group that decides it there gives it, and
 * every live grant holding it that applies there, with its people. Outside a workspace only the
 * default group and grants that apply everywhere count. `grants` comes from the caller, which
 * reads the organization's grants once.
 */
export async function readAccessItemHolders(
  organizationId: string,
  itemKey: string,
  workspaceId: string | null,
  catalog: AccessRequestCatalog,
  grantsHoldingItem: readonly {
    id: string
    name: string
    reason: string
    endsAt: Date | null
    workspaceIds: string[]
    directoryGroup: AccessGrantDirectoryGroupRef | null
    items: { key: string; includedForKey: string | null }[]
  }[],
  executor: DbOrTx = db,
  now: Date = new Date()
): Promise<AccessItemHolders> {
  const item = parseAccessItemKey(itemKey)
  if (!item) return { item: itemKey, groups: [], grants: [] }
  const groups = workspaceId
    ? await resolveWorkspaceGroups(organizationId, workspaceId, executor)
    : [await resolveDefaultGroup(organizationId, executor)].filter(
        (group): group is ResolvedPermissionGroup => group !== null
      )
  const applying = grantsHoldingItem.filter(
    (grant) =>
      (!grant.endsAt || grant.endsAt > now) &&
      (grant.workspaceIds.length === 0 ||
        (workspaceId !== null && grant.workspaceIds.includes(workspaceId)))
  )
  const members = applying.length
    ? await executor
        .select({
          grantId: accessGrantMember.grantId,
          userId: accessGrantMember.userId,
          name: user.name,
          email: user.email,
          endsAt: accessGrantMember.endsAt,
        })
        .from(accessGrantMember)
        .innerJoin(user, eq(user.id, accessGrantMember.userId))
        .where(
          and(
            inArray(
              accessGrantMember.grantId,
              applying.map((grant) => grant.id)
            ),
            or(isNull(accessGrantMember.endsAt), gt(accessGrantMember.endsAt, now))
          )
        )
        .orderBy(asc(user.email), asc(accessGrantMember.userId))
        .limit(MAX_LISTED_ACCESS_GRANT_MEMBERS)
    : []
  return {
    item: itemKey,
    groups: groups.map((group) => ({
      permissionGroupId: group.permissionGroupId,
      groupName: group.groupName,
      resolution: group.resolution,
      state: getAccessItemState(item, group.config, catalog),
    })),
    grants: applying.map((grant) => ({
      grantId: grant.id,
      grantName: grant.name,
      reason: grant.reason,
      endsAt: grant.endsAt,
      workspaceIds: grant.workspaceIds,
      includedForKey: grant.items.find((entry) => entry.key === itemKey)?.includedForKey ?? null,
      members: members
        .filter((row) => row.grantId === grant.id)
        .map(({ userId, name, email, endsAt }) => ({ userId, name, email, endsAt })),
      directoryGroup: grant.directoryGroup,
    })),
  }
}
