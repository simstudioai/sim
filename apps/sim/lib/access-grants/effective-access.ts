import { db } from '@sim/db'
import { type AccessGrantAudience, accessGrantMember, user } from '@sim/db/schema'
import { and, asc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import { MAX_LISTED_ACCESS_GRANT_MEMBERS } from '@/lib/access-grants/constants'
import type { AccessGrantDirectoryGroupRef } from '@/lib/access-grants/repository'
import {
  type AccessRequestCatalog,
  getAccessItemState,
  type PermissionGroupAccessState,
} from '@/lib/access-requests/targets'
import type { DbOrTx } from '@/lib/db/types'
import {
  type AccessGrantItemOutcome,
  applyAccessGrants,
} from '@/lib/permission-groups/access-grants'
import { accessGrantAppliesAt } from '@/lib/permission-groups/access-grants.server'
import {
  accessItemConfigKey,
  isAccessItemRestricted,
  parseAccessItemKey,
} from '@/lib/permission-groups/access-items'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  type PermissionGroupConfig,
  type PermissionGroupConfigKey,
} from '@/lib/permission-groups/fields'
import {
  loadGroupAndGrants,
  mergeEnvAllowlist,
  resolveDefaultGroup,
  type ResolvedPermissionGroup,
  resolveWorkspaceGroup,
} from '@/lib/permission-groups/resolve.server'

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

interface EffectiveAccess {
  userId: string
  workspaceId: string | null
  group: Pick<ResolvedPermissionGroup, 'permissionGroupId' | 'groupName' | 'resolution'> | null
  settings: EffectiveAccessSetting[]
  grants: {
    grantId: string
    grantName: string
    reason: string
    endsAt: Date | null
    /** The member's personal grant, which approving their own requests made. */
    personal: boolean
    audience: AccessGrantAudience
    items: { key: string; outcome: AccessGrantItemOutcome | 'deployment_restricted' }[]
  }[]
}

/** {@link EffectiveAccess} with who the member is, as the admin views show it. */
export interface MemberEffectiveAccess extends EffectiveAccess {
  member: { name: string | null; email: string }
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
  const {
    group,
    grantItems: items,
    exempt,
  } = await loadGroupAndGrants(userId, organizationId, workspaceId, executor)
  const applied = applyAccessGrants(group?.config ?? null, items)
  const config = mergeEnvAllowlist(applied.config)
  /** The deployment's `ALLOWED_INTEGRATIONS` still applies after a grant, as at the gates. */
  const outcomes = applied.outcomes.map(({ item, outcome }) => {
    const parsed = parseAccessItemKey(item.targetKey)
    return outcome === 'lifted' && config && parsed && isAccessItemRestricted(parsed, config)
      ? { item, outcome: 'deployment_restricted' as const }
      : { item, outcome }
  })
  const grants = new Map<string, EffectiveAccess['grants'][number]>()
  for (const { item, outcome } of outcomes) {
    const entry = grants.get(item.grantId) ?? {
      grantId: item.grantId,
      grantName: item.grantName,
      reason: item.reason,
      endsAt: item.endsAt,
      personal: item.personal,
      audience: item.audience,
      items: [],
    }
    entry.items.push({ key: item.targetKey, outcome })
    grants.set(item.grantId, entry)
  }
  const lifted = outcomes.filter(({ outcome }) => outcome === 'lifted')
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
      {
        ...(config ?? DEFAULT_PERMISSION_GROUP_CONFIG),
        /** Off unless given, and an exempt person always has it (`resolvePersonalKeyAccess`). */
        ...(exempt ? { allowSearchApi: true } : {}),
      },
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
  /** The group that decides the item at the place, if any, and whether it allows it. */
  groups: {
    permissionGroupId: string
    groupName: string
    resolution: ResolvedPermissionGroup['resolution']
    state: PermissionGroupAccessState
  }[]
  /**
   * Live grants that hold the item and apply at the place, with the people they name; a workspace
   * grant names none, and gives it to everyone working in its workspaces and every run there.
   */
  grants: {
    grantId: string
    grantName: string
    reason: string
    endsAt: Date | null
    audience: AccessGrantAudience
    appliesEverywhere: boolean
    workspaceIds: string[]
    includedForKey: string | null
    /** Everyone named by hand, counting those whose access has ended. */
    memberCount: number
    /** People named by hand whose access has not ended, at most 500 per grant. */
    members: { userId: string; name: string | null; email: string; endsAt: Date | null }[]
    directoryGroup: AccessGrantDirectoryGroupRef | null
  }[]
  /** Whether more personal grants hold the item there than `grants` lists. */
  personalGrantsTruncated: boolean
}

/**
 * Who has an item at a place, and why: the state the group governing the place gives it, and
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
    audience: AccessGrantAudience
    appliesEverywhere: boolean
    workspaceIds: string[]
    memberCount: number
    directoryGroup: AccessGrantDirectoryGroupRef | null
    items: { key: string; includedForKey: string | null }[]
  }[],
  personalGrantsTruncated: boolean,
  memberLimit: number = MAX_LISTED_ACCESS_GRANT_MEMBERS,
  executor: DbOrTx = db,
  now: Date = new Date()
): Promise<AccessItemHolders> {
  const item = parseAccessItemKey(itemKey)
  if (!item) return { item: itemKey, groups: [], grants: [], personalGrantsTruncated }
  const governing = workspaceId
    ? await resolveWorkspaceGroup(organizationId, workspaceId, executor)
    : await resolveDefaultGroup(organizationId, executor)
  const groups = governing ? [governing] : []
  const applying = grantsHoldingItem.filter(
    (grant) =>
      (!grant.endsAt || grant.endsAt > now) &&
      accessGrantAppliesAt(grant.appliesEverywhere ? null : grant.workspaceIds, workspaceId)
  )
  /** Each grant lists at most `memberLimit` people; `memberCount` counts all. */
  const ranked = executor
    .select({
      grantId: accessGrantMember.grantId,
      userId: accessGrantMember.userId,
      name: user.name,
      email: user.email,
      endsAt: accessGrantMember.endsAt,
      rank: sql<number>`row_number() over (partition by ${accessGrantMember.grantId} order by ${user.email}, ${accessGrantMember.userId})`.as(
        'rank'
      ),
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
    .as('ranked')
  const members = applying.length
    ? await executor
        .select()
        .from(ranked)
        .where(lte(ranked.rank, memberLimit))
        .orderBy(asc(ranked.grantId), asc(ranked.rank))
    : []
  return {
    item: itemKey,
    personalGrantsTruncated,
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
      audience: grant.audience,
      appliesEverywhere: grant.appliesEverywhere,
      workspaceIds: grant.workspaceIds,
      includedForKey: grant.items.find((entry) => entry.key === itemKey)?.includedForKey ?? null,
      memberCount: grant.memberCount,
      members: members
        .filter((row) => row.grantId === grant.id)
        .map(({ userId, name, email, endsAt }) => ({ userId, name, email, endsAt })),
      directoryGroup: grant.directoryGroup,
    })),
  }
}
