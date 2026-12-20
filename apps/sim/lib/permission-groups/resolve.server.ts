/**
 * Resolves the permission group governing a user, and its config.
 *
 * Lives here rather than in `ee/access-control` because the authorization
 * funnel reads it: `capability-assertions.ts` and `config-scope.server.ts` sit
 * under `@/lib/core/application`, which ~24 domain `operations.ts` modules
 * import. `ee/access-control/utils/permission-check.ts` also holds the model,
 * block and tool gates, and those reach the provider registry, the block
 * registry and the billing barrel — a graph no authorization decision should
 * load. Splitting resolution out is what keeps the funnel light;
 * `scripts/check-application-graph.ts` fails the build if the edge returns.
 *
 * `permission-check.ts` re-exports these, so the surfaces that read every
 * validator from one module are unaffected.
 */
import { db } from '@sim/db'
import { permissionGroup, permissionGroupMember, permissionGroupWorkspace } from '@sim/db/schema'
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { isOrganizationGovernanceActive } from '@/lib/billing/core/subscription'
import {
  getAllowedIntegrationsFromEnv,
  isAccessControlEnabled,
  isHosted,
} from '@/lib/core/config/env-flags'
import type { DbOrTx } from '@/lib/db/types'
import {
  type ApplicableAccessGrantItem,
  applyAccessGrants,
} from '@/lib/permission-groups/access-grants'
import {
  accessGrantItemsForWorkspace,
  loadHeldAccessGrantItems,
} from '@/lib/permission-groups/access-grants.server'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  parsePermissionGroupConfig,
  type PermissionGroupConfig,
} from '@/lib/permission-groups/fields'
import { intersectIntegrationAllowlists } from '@/lib/permission-groups/integration-allowlist'
import { getWorkspaceWithOwner } from '@/lib/workspaces/permissions/utils'

/**
 * Merges the env allowlist into a permission config.
 *
 * Returns null only when neither layer restricts anything. Otherwise the group's
 * own allowlist is intersected with the env one by
 * {@link intersectIntegrationAllowlists}, which canonicalizes both sides — case
 * *and* successor — before intersecting. Both matter here: a stored config
 * reaches this function straight off the wire, where the contract permits any
 * casing, and the two layers are written independently, so one can name a
 * retired id (`ALLOWED_INTEGRATIONS=slack`) while the other names its successor
 * (`slack_v2`). Intersecting those textually yields the empty allowlist, which
 * refuses an integration both layers allow. The result is therefore in the
 * resolved vocabulary, and callers must judge a block type through
 * `resolveAccessControlBlockType` before testing membership.
 */
export function mergeEnvAllowlist(
  config: PermissionGroupConfig | null
): PermissionGroupConfig | null {
  const envAllowlist = getAllowedIntegrationsFromEnv()
  if (config === null && envAllowlist === null) return null

  const base = config ?? DEFAULT_PERMISSION_GROUP_CONFIG
  return {
    ...base,
    allowedIntegrations: intersectIntegrationAllowlists(base.allowedIntegrations, envAllowlist),
  }
}

/**
 * A person's config at a place: the config of the group governing them there, with each of their
 * access grants for that place applied ({@link applyAccessGrants}), then the env allowlist, which no
 * grant can widen. Every resolution of a person's config ends here, so the workspace, account-level
 * and batch reads cannot disagree about what a grant gives.
 */
function effectiveConfig(
  groupConfig: PermissionGroupConfig | null,
  grantItems: readonly ApplicableAccessGrantItem[]
): PermissionGroupConfig | null {
  return mergeEnvAllowlist(applyAccessGrants(groupConfig, grantItems).config)
}

/**
 * Whether a resolution counts the person's access grants. Only a person acting for themselves
 * has grants: a run whose actor stands in for nobody in particular (a schedule billed to the
 * workspace's account, a public chat running as its deployer) resolves the group alone. Every
 * caller states it, from its principal ({@link principalHoldsGrants}) or its run.
 */
export interface PermissionResolutionOptions {
  grants: boolean
}

/**
 * The permission group that governs a user in a given context, with its parsed
 * config. Shared by the executor path and the `/api/permission-groups/user`
 * route so resolution never drifts between the two.
 */
export interface ResolvedPermissionGroup {
  permissionGroupId: string
  groupName: string
  resolution: 'explicit-member' | 'all-members' | 'default'
  config: PermissionGroupConfig
}

export interface UserAccessControlContext {
  organizationId: string | null
  entitled: boolean
  permissionGroup: {
    id: string
    name: string
    resolution: ResolvedPermissionGroup['resolution']
  } | null
  config: PermissionGroupConfig | null
}

function inactiveUserAccessControlContext(organizationId: string | null): UserAccessControlContext {
  return {
    organizationId,
    entitled: false,
    permissionGroup: null,
    config: mergeEnvAllowlist(null),
  }
}

/**
 * The organization's single default group (`isDefault`), or `null`.
 *
 * The executor is required, not defaulted: a caller that must read the group
 * under `acquirePermissionGroupOrgLock` has to read it on the transaction's own
 * connection, and a default would let that caller silently check out a second
 * pooled connection while advisory locks are held.
 */
export async function resolveDefaultGroup(
  organizationId: string,
  executor: DbOrTx
): Promise<ResolvedPermissionGroup | null> {
  const [defaultGroup] = await executor
    .select({
      id: permissionGroup.id,
      name: permissionGroup.name,
      config: permissionGroup.config,
    })
    .from(permissionGroup)
    .where(
      and(eq(permissionGroup.organizationId, organizationId), eq(permissionGroup.isDefault, true))
    )
    .limit(1)

  if (!defaultGroup) {
    return null
  }

  return {
    permissionGroupId: defaultGroup.id,
    groupName: defaultGroup.name,
    resolution: 'default',
    config: parsePermissionGroupConfig(defaultGroup.config),
  }
}

/**
 * Resolve the group governing `userId` in `workspaceId` (which belongs to
 * `organizationId`). One effective group per workspace, by precedence:
 *   1. a non-default group targeting this workspace that `userId` is an explicit
 *      member of, else
 *   2. a non-default group in `inherit` mode targeting this workspace that has no
 *      explicit members — governs all members of the workspace, including
 *      external members, else
 *   3. the organization's default group (also governs external members), else
 *   4. `null` (unrestricted).
 *
 * Assignment-time conflict checks keep this unambiguous: at most one all-members
 * group per workspace, and a user is an explicit member of at most one group per
 * workspace. If an overlap nonetheless exists, the oldest group wins — rows are
 * ordered by `created_at` (then `id`).
 *
 * A group in `explicit` membership mode is excluded from step 2: it governs
 * exactly its member rows and therefore governs nobody when empty. Directory-
 * provisioned groups use that mode, so an identity provider removing the last
 * member narrows the group to nobody rather than silently widening it to
 * everyone in its workspaces.
 *
 * Callers gate on enterprise entitlement before invoking this and merge the env
 * allowlist afterwards.
 */
export async function resolveWorkspaceGroup(
  userId: string,
  organizationId: string,
  workspaceId: string,
  executor: DbOrTx = db
): Promise<ResolvedPermissionGroup | null> {
  const rows = await loadWorkspaceGroupCandidates(organizationId, workspaceId, userId, executor)
  const governing = pickGoverningGroup(rows)

  if (governing) {
    return {
      permissionGroupId: governing.group.id,
      groupName: governing.group.name,
      resolution: governing.resolution,
      config: parsePermissionGroupConfig(governing.group.config),
    }
  }

  return resolveDefaultGroup(organizationId, executor)
}

/**
 * The non-default group that governs a user in one workspace, from the groups targeting it oldest
 * first: one they are an explicit member of, else one governing all members. `null` leaves the
 * workspace to the organization's default group.
 */
function pickGoverningGroup<
  G extends { isMember: boolean; hasMembers: boolean; membershipMode: string },
>(groups: readonly G[]): { group: G; resolution: 'explicit-member' | 'all-members' } | null {
  const explicitMemberGroup = groups.find((group) => group.isMember)
  if (explicitMemberGroup) return { group: explicitMemberGroup, resolution: 'explicit-member' }
  const allMembersGroup = groups.find(governsAllMembers)
  return allMembersGroup ? { group: allMembersGroup, resolution: 'all-members' } : null
}

/**
 * The config governing `userId` in each of `workspaceIds`, all in `organizationId`, as
 * {@link resolveVerifiedUserAccessControlContext} resolves one workspace's, in a fixed number of
 * reads however many workspaces there are. Callers establish access to the workspaces first.
 */
export async function resolveUserPermissionConfigsForWorkspaces(
  userId: string,
  organizationId: string,
  workspaceIds: readonly string[],
  options: PermissionResolutionOptions
): Promise<Map<string, PermissionGroupConfig | null>> {
  const ungoverned = () =>
    new Map(workspaceIds.map((workspaceId) => [workspaceId, mergeEnvAllowlist(null)]))
  if (workspaceIds.length === 0) return ungoverned()
  if (!(await isOrganizationPermissionRegimeActive(organizationId))) return ungoverned()

  const [targets, grantItems] = await Promise.all([
    loadWorkspaceTargets(userId, organizationId, workspaceIds),
    options.grants
      ? loadHeldAccessGrantItems(userId, organizationId, {
          kind: 'workspaces',
          workspaceIds: [...workspaceIds],
        })
      : [],
  ])
  const targetsByWorkspace = new Map<string, typeof targets>()
  for (const target of targets) {
    const list = targetsByWorkspace.get(target.workspaceId)
    if (list) list.push(target)
    else targetsByWorkspace.set(target.workspaceId, [target])
  }
  const governingConfigs = new Map(
    workspaceIds.map((workspaceId) => {
      const governing = pickGoverningGroup(targetsByWorkspace.get(workspaceId) ?? [])
      return [workspaceId, governing ? parsePermissionGroupConfig(governing.group.config) : null]
    })
  )
  const defaultConfig = [...governingConfigs.values()].includes(null)
    ? ((await resolveDefaultGroup(organizationId, db))?.config ?? null)
    : null

  return new Map(
    workspaceIds.map((workspaceId) => [
      workspaceId,
      effectiveConfig(
        governingConfigs.get(workspaceId) ?? defaultConfig,
        accessGrantItemsForWorkspace(grantItems, workspaceId)
      ),
    ])
  )
}

/** The non-default groups targeting any of `workspaceIds`, oldest first, with `userId`'s membership. */
function loadWorkspaceTargets(
  userId: string,
  organizationId: string,
  workspaceIds: readonly string[]
) {
  return db
    .select({
      workspaceId: permissionGroupWorkspace.workspaceId,
      config: permissionGroup.config,
      ...groupCandidateColumns(userId),
    })
    .from(permissionGroup)
    .innerJoin(
      permissionGroupWorkspace,
      eq(permissionGroupWorkspace.permissionGroupId, permissionGroup.id)
    )
    .where(
      and(
        eq(permissionGroup.organizationId, organizationId),
        eq(permissionGroup.isDefault, false),
        inArray(permissionGroupWorkspace.workspaceId, [...workspaceIds])
      )
    )
    .orderBy(asc(permissionGroup.createdAt), asc(permissionGroup.id))
}

/**
 * Every group that governs someone in `workspaceId` under {@link resolveWorkspaceGroup}'s
 * precedence: the non-default groups targeting it that have members or govern all members, and
 * the organization's default group unless an all-members group displaces it. For a question about
 * the workspace rather than one person, such as whether anyone there must have invitations
 * approved. Empty when the organization's governance is inactive.
 */
export async function resolveWorkspaceGroups(
  organizationId: string,
  workspaceId: string,
  executor: DbOrTx = db
): Promise<ResolvedPermissionGroup[]> {
  if (!isHosted && !isAccessControlEnabled) return []
  if (!(await isOrganizationGovernanceActive(organizationId, executor))) return []
  const rows = await loadWorkspaceGroupCandidates(organizationId, workspaceId, null, executor)
  const governing: ResolvedPermissionGroup[] = rows
    .filter((row) => row.hasMembers || governsAllMembers(row))
    .map((row) => ({
      permissionGroupId: row.id,
      groupName: row.name,
      resolution: row.hasMembers ? 'explicit-member' : 'all-members',
      config: parsePermissionGroupConfig(row.config),
    }))
  if (rows.some(governsAllMembers)) return governing
  const defaultGroup = await resolveDefaultGroup(organizationId, executor)
  return defaultGroup ? [...governing, defaultGroup] : governing
}

/** A group with no explicit members in `inherit` mode governs everyone in its workspaces. */
function governsAllMembers(row: { hasMembers: boolean; membershipMode: string }): boolean {
  return !row.hasMembers && row.membershipMode === 'inherit'
}

/** What {@link pickGoverningGroup} reads of a group, with `userId`'s membership in it. */
function groupCandidateColumns(userId: string | null) {
  return {
    id: permissionGroup.id,
    isMember: userId
      ? sql<boolean>`exists (
          select 1 from ${permissionGroupMember}
          where ${permissionGroupMember.permissionGroupId} = ${permissionGroup.id}
            and ${permissionGroupMember.userId} = ${userId}
        )`
      : sql<boolean>`false`,
    hasMembers: sql<boolean>`exists (
      select 1 from ${permissionGroupMember}
      where ${permissionGroupMember.permissionGroupId} = ${permissionGroup.id}
    )`,
    membershipMode: permissionGroup.membershipMode,
  }
}

/** The non-default groups targeting `workspaceId`, oldest first, with `userId`'s membership. */
function loadWorkspaceGroupCandidates(
  organizationId: string,
  workspaceId: string,
  userId: string | null,
  executor: DbOrTx
) {
  return executor
    .select({
      name: permissionGroup.name,
      config: permissionGroup.config,
      ...groupCandidateColumns(userId),
    })
    .from(permissionGroup)
    .innerJoin(
      permissionGroupWorkspace,
      and(
        eq(permissionGroupWorkspace.permissionGroupId, permissionGroup.id),
        eq(permissionGroupWorkspace.workspaceId, workspaceId)
      )
    )
    .where(
      and(eq(permissionGroup.organizationId, organizationId), eq(permissionGroup.isDefault, false))
    )
    .orderBy(asc(permissionGroup.createdAt), asc(permissionGroup.id))
}

/**
 * Resolve the effective permission-group config for a user in the context of a
 * specific workspace. The workspace is mapped to its organization and the
 * governing group is resolved with specific-over-all precedence, then the
 * person's grants for the workspace are applied unless `options.grants` is false.
 *
 * Returns `null` (after env merge) when the workspace has no organization, the
 * organization isn't on an enterprise plan, or no group governs the user.
 *
 * The env-level integration allowlist is always merged last so self-hosted
 * deployments can constrain integrations without touching the DB.
 */
async function resolveUserAccessControlContextForOrganization(
  userId: string,
  workspaceId: string,
  organizationId: string | null,
  options: PermissionResolutionOptions,
  executor?: DbOrTx
): Promise<UserAccessControlContext> {
  if (!organizationId) return inactiveUserAccessControlContext(null)

  /**
   * The governance reader, not the feature gate: an unentitled organization resolves to
   * `config: null`, and `null` is not a smaller permission set — it is *no* permission group at
   * all: every capability allowed, every allowlist off. So neither a read failure nor a payment
   * one may answer here; both would be indistinguishable from a genuine plan lapse and would lift
   * the whole regime. It throws on the first and keeps governing through the second.
   */
  const isEnterprise = executor
    ? await isOrganizationGovernanceActive(organizationId, executor)
    : await isOrganizationGovernanceActive(organizationId)
  if (!isEnterprise) {
    return inactiveUserAccessControlContext(organizationId)
  }

  const [resolved, grantItems] = await Promise.all([
    resolveWorkspaceGroup(userId, organizationId, workspaceId, executor ?? db),
    !options.grants
      ? []
      : loadHeldAccessGrantItems(
          userId,
          organizationId,
          { kind: 'workspaces', workspaceIds: [workspaceId] },
          executor ?? db
        ),
  ])
  return {
    organizationId,
    entitled: true,
    permissionGroup: resolved
      ? {
          id: resolved.permissionGroupId,
          name: resolved.groupName,
          resolution: resolved.resolution,
        }
      : null,
    config: effectiveConfig(resolved?.config ?? null, grantItems),
  }
}

/**
 * Resolves Access Control from an organization ID obtained from an already
 * access-checked workspace. This function does not independently authorize the
 * user for the workspace; callers must establish that boundary first.
 */
export async function resolveVerifiedUserAccessControlContext(
  userId: string,
  workspaceId: string,
  organizationId: string | null,
  options: PermissionResolutionOptions,
  executor?: DbOrTx
): Promise<UserAccessControlContext> {
  if (!isHosted && !isAccessControlEnabled) {
    return inactiveUserAccessControlContext(null)
  }
  return resolveUserAccessControlContextForOrganization(
    userId,
    workspaceId,
    organizationId,
    options,
    executor
  )
}

/**
 * The unverified counterpart of {@link resolveVerifiedUserAccessControlContext}:
 * it loads the workspace itself to learn the owning organization.
 *
 * For the callers that have not already access-checked the workspace — a raw
 * route, typically. Everything else holds the organization id already and
 * should pass it, rather than paying for a second lookup of a value it has.
 */
export async function getUserPermissionConfig(
  userId: string,
  workspaceId: string,
  options: PermissionResolutionOptions,
  executor?: DbOrTx
): Promise<PermissionGroupConfig | null> {
  if (!isHosted && !isAccessControlEnabled) {
    return mergeEnvAllowlist(null)
  }

  const workspace = await getWorkspaceWithOwner(workspaceId, {
    includeArchived: true,
    ...(executor ? { executor } : {}),
  })
  const context = await resolveUserAccessControlContextForOrganization(
    userId,
    workspaceId,
    workspace?.organizationId ?? null,
    options,
    executor
  )
  return context.config
}

/**
 * Org-addressed variant of {@link getUserPermissionConfig}: a person's account-level config, for
 * an act outside any workspace (organization-level invitations, CLI and OAuth sign-in, an
 * organization chat). Non-default groups target specific workspaces and never gate
 * organization-level actions, so this resolves the organization's default group, which governs
 * everyone not covered by a workspace group, plus `userId`'s grants that apply everywhere.
 *
 * `userId` is the person acting. Pass `null` when the act has no person behind it, or names the
 * organization rather than anyone in it: the default group then applies alone.
 */
export async function getUserPermissionConfigForOrganization(
  organizationId: string,
  userId: string | null,
  executor?: DbOrTx
): Promise<PermissionGroupConfig | null> {
  if (!(await isOrganizationPermissionRegimeActive(organizationId, executor))) {
    return mergeEnvAllowlist(null)
  }
  return getEntitledOrganizationPermissionConfig(organizationId, userId, executor ?? db)
}

/**
 * Whether permission groups govern `organizationId` at all — the deployment
 * enables Access Control, and the organization holds the Enterprise entitlement
 * that turns the regime on.
 *
 * Callers that serialize entitlement changes with an organization mutation
 * lock must pass their transaction after acquiring that lock. The executor is
 * part of the entitlement cache key, so this read cannot reuse a preflight
 * result. A permission-group lock alone only serializes group writes.
 *
 * Reads governance rather than feature entitlement, for the same reason as in
 * {@link resolveUserAccessControlContextForOrganization}.
 */
export async function isOrganizationPermissionRegimeActive(
  organizationId: string,
  executor?: DbOrTx
): Promise<boolean> {
  if (!isHosted && !isAccessControlEnabled) return false
  return executor
    ? isOrganizationGovernanceActive(organizationId, executor)
    : isOrganizationGovernanceActive(organizationId)
}

/**
 * What a person may do with their own API keys, across every group that names them and their grants.
 *
 * `config` is the person's account-level config, as {@link getUserPermissionConfigForOrganization}
 * reads it, and still decides everything else a personal key reaches (Knowledge Base for Search, Chat for the
 * Assistant). The two grants read every group that applies to the person instead: the default group,
 * which covers every member, and any other group that names them as a member. A group without members
 * names no one, even in `inherit` mode, since a personal key belongs to no workspace.
 *
 * - `searchApiGranted`: some such group turns on the Search API.
 * - `generalScopesGranted`: some such group allows API keys, so the person may create a personal
 *   key for the General API. A group other than the default must also leave Personal API Keys
 *   allowed, so a group that withholds using personal keys never grants creating one. This only
 *   widens who may create a key; each request with it is still checked against the group of the
 *   workspace it reaches.
 *
 * Each also holds when `config` allows it, which counts the person's grants that apply everywhere,
 * so a grant of API keys or Search API gives it like a group naming them. Where permission groups
 * govern nothing both are granted, as every rule allows. Where they govern and no group or grant
 * gives Search, it is not granted, for admins too. Callers establish current membership first.
 * Nothing is cached, so removing a group or grant applies to the next request.
 */
export async function resolvePersonalKeyAccess(
  userId: string,
  organizationId: string,
  executor?: DbOrTx
): Promise<{
  config: PermissionGroupConfig | null
  searchApiGranted: boolean
  generalScopesGranted: boolean
}> {
  if (!(await isOrganizationPermissionRegimeActive(organizationId, executor))) {
    return { config: mergeEnvAllowlist(null), searchApiGranted: true, generalScopesGranted: true }
  }
  const [rows, grantItems] = await Promise.all([
    (executor ?? db)
      .select({ isDefault: permissionGroup.isDefault, config: permissionGroup.config })
      .from(permissionGroup)
      .leftJoin(
        permissionGroupMember,
        and(
          eq(permissionGroupMember.permissionGroupId, permissionGroup.id),
          eq(permissionGroupMember.userId, userId)
        )
      )
      .where(
        and(
          eq(permissionGroup.organizationId, organizationId),
          or(eq(permissionGroup.isDefault, true), isNotNull(permissionGroupMember.id))
        )
      ),
    loadHeldAccessGrantItems(userId, organizationId, { kind: 'account' }, executor ?? db),
  ])
  const groups = rows.map(({ isDefault, config }) => ({
    isDefault,
    config: parsePermissionGroupConfig(config),
  }))
  const defaultConfig = groups.find(({ isDefault }) => isDefault)?.config ?? null
  const accountConfig = applyAccessGrants(defaultConfig, grantItems).config
  return {
    config: mergeEnvAllowlist(accountConfig),
    searchApiGranted:
      Boolean(accountConfig?.allowSearchApi) || groups.some(({ config }) => config.allowSearchApi),
    generalScopesGranted:
      !accountConfig ||
      !capabilityDeniedBy('api_keys.manage', accountConfig) ||
      groups.some(
        ({ isDefault, config }) =>
          !capabilityDeniedBy('api_keys.manage', config) &&
          (isDefault || !capabilityDeniedBy('personal_api_key.use', config))
      ),
  }
}

/**
 * The organization-level permission config for an organization already known to
 * be governed — the second half of {@link getUserPermissionConfigForOrganization},
 * callable on a transaction executor.
 *
 * Callers MUST have established {@link isOrganizationPermissionRegimeActive}
 * first; this function does not re-check entitlement, and reading it as though
 * it did would apply an unentitled organization's stale default group.
 */
export async function getEntitledOrganizationPermissionConfig(
  organizationId: string,
  userId: string | null,
  executor: DbOrTx
): Promise<PermissionGroupConfig | null> {
  const [resolved, grantItems] = await Promise.all([
    resolveDefaultGroup(organizationId, executor),
    userId ? loadHeldAccessGrantItems(userId, organizationId, { kind: 'account' }, executor) : [],
  ])
  return effectiveConfig(resolved?.config ?? null, grantItems)
}
