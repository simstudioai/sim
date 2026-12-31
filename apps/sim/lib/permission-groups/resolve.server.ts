/**
 * Resolves the permission group governing a user, and its config.
 *
 * Lives apart from `permission-check.ts` because the authorization funnel
 * reads it: `capability-assertions.ts` and `config-scope.server.ts` sit under
 * `@/lib/core/application`, which ~24 domain `operations.ts` modules import.
 * `permission-check.ts` holds the model, block and tool gates, and those reach
 * the provider registry, the block registry and the billing barrel — a graph no
 * authorization decision should load. Splitting resolution out is what keeps
 * the funnel light; `scripts/check-application-graph.ts` fails the build if the
 * edge returns.
 *
 * `permission-check.ts` re-exports these, so the surfaces that read every
 * validator from one module are unaffected.
 */
import { db } from '@sim/db'
import { permissionGroup, permissionGroupWorkspace } from '@sim/db/schema'
import { and, asc, eq, inArray, isNotNull, or } from 'drizzle-orm'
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
  type AccessGrantPlace,
  type HeldAccessGrantItem,
  loadHeldAccessGrantItems,
} from '@/lib/permission-groups/access-grants.server'
import { accessItemKey } from '@/lib/permission-groups/access-items'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import type { PermissionAccess } from '@/lib/permission-groups/exemption-use.server'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  parsePermissionGroupConfig,
  type PermissionGroupConfig,
} from '@/lib/permission-groups/fields'
import { intersectIntegrationAllowlists } from '@/lib/permission-groups/integration-allowlist'
import {
  getWorkspaceWithOwner,
  isOrganizationAdminOrOwner,
} from '@/lib/workspaces/permissions/utils'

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

/** The access of a call no group governs, which the server's own allowlist still limits. */
export function ungoverned(): PermissionAccess {
  return { config: mergeEnvAllowlist(null), lifted: null }
}

/** What applies at a place beyond the group governing it. */
interface AccessBeyondGroup {
  /** No group governs the person acting: they are an owner or admin of the organization. */
  exempt: boolean
  /** The workspace's grants, and the person's own. */
  grantItems: HeldAccessGrantItem[]
}

/**
 * Whether permission groups leave `userId` unrestricted in `organizationId`: its owners and admins
 * are exempt from every group. The one place that rule is decided. It is about the person, so ask
 * it only when they act for themselves; {@link loadAccessBeyondGroup} does so for every resolution.
 */
function isExemptFromPermissionGroups(
  userId: string,
  organizationId: string,
  executor: DbOrTx
): Promise<boolean> {
  return isOrganizationAdminOrOwner(userId, organizationId, executor)
}

/**
 * {@link AccessBeyondGroup} for `userId` at `place`. `null` is an act with no person behind it,
 * which has the workspace's grants alone.
 */
async function loadAccessBeyondGroup(
  userId: string | null,
  organizationId: string,
  place: AccessGrantPlace,
  executor: DbOrTx
): Promise<AccessBeyondGroup> {
  const [exempt, grantItems] = await Promise.all([
    userId !== null && isExemptFromPermissionGroups(userId, organizationId, executor),
    loadHeldAccessGrantItems(userId, organizationId, place, executor),
  ])
  return { exempt, grantItems }
}

/**
 * The group governing `userId` at a place, and the grant items that apply there, read together: in a
 * workspace, the group {@link resolveWorkspaceGroup} picks, the workspace's grants and their own;
 * outside one, the default group and their own; and no group for someone exempt
 * ({@link isExemptFromPermissionGroups}). `exempt` says so, since being exempt also gives what no
 * group withholds but only one gives (Search API), and `lifted` is the group that would govern
 * them. `null` is an act with no person behind it, which has the group and the workspace's grants.
 * The caller has established that permission groups govern the organization.
 */
export async function loadGroupAndGrants(
  userId: string | null,
  organizationId: string,
  workspaceId: string | null,
  executor: DbOrTx = db
): Promise<{
  group: ResolvedPermissionGroup | null
  grantItems: HeldAccessGrantItem[]
  exempt: boolean
  lifted: ResolvedPermissionGroup | null
}> {
  const [group, { exempt, grantItems }] = await Promise.all([
    workspaceId
      ? resolveWorkspaceGroup(organizationId, workspaceId, executor)
      : resolveDefaultGroup(organizationId, executor),
    loadAccessBeyondGroup(
      userId,
      organizationId,
      workspaceId ? { kind: 'workspaces', workspaceIds: [workspaceId] } : { kind: 'account' },
      executor
    ),
  ])
  return exempt
    ? { group: null, grantItems, exempt, lifted: group }
    : { group, grantItems, exempt, lifted: null }
}

/**
 * The config in force at a place: the config of the group governing it, with each access grant that
 * applies there ({@link applyAccessGrants}), then the env allowlist, which neither an exemption nor
 * a grant can widen. Every resolution of a config ends here, so the workspace, account-level and
 * batch reads cannot disagree.
 */
function effectiveConfig(
  groupConfig: PermissionGroupConfig | null,
  grantItems: readonly ApplicableAccessGrantItem[]
): PermissionGroupConfig | null {
  return mergeEnvAllowlist(applyAccessGrants(groupConfig, grantItems).config)
}

/** {@link PermissionAccess} at a place, from what {@link loadGroupAndGrants} read there. */
function permissionAccess(
  { group, grantItems, lifted }: Awaited<ReturnType<typeof loadGroupAndGrants>>,
  place: { userId: string | null; organizationId: string; workspaceId: string | null }
): PermissionAccess {
  const { userId, organizationId, workspaceId } = place
  return {
    config: effectiveConfig(group?.config ?? null, grantItems),
    lifted:
      lifted && userId !== null
        ? {
            id: lifted.permissionGroupId,
            name: lifted.groupName,
            organizationId,
            workspaceId,
            userId,
            config: effectiveConfig(lifted.config, grantItems),
          }
        : null,
  }
}

/**
 * Whether a resolution counts what the person acting has of their own: their access grants, and an
 * owner's or admin's exemption. Only a person acting for themselves has any: a run whose actor
 * stands in for nobody in particular (a schedule billed to the workspace's account, a public chat
 * running as its deployer) resolves the group with the workspace's grants, which count either way.
 * Every caller states it, from its principal ({@link principalHoldsGrants}) or its run.
 */
export interface PermissionResolutionOptions {
  grants: boolean
}

/**
 * The permission group that governs a place, with its parsed config: `workspace` when a non-default
 * group lists the workspace, `default` when the organization's default group applies. Shared by the
 * executor path and the `/api/permission-groups/user` route so resolution never drifts between the two.
 */
export interface ResolvedPermissionGroup {
  permissionGroupId: string
  groupName: string
  resolution: 'workspace' | 'default'
  config: PermissionGroupConfig
}

export interface UserAccessControlContext extends PermissionAccess {
  organizationId: string | null
  entitled: boolean
  permissionGroup: {
    id: string
    name: string
    resolution: ResolvedPermissionGroup['resolution']
  } | null
}

function inactiveUserAccessControlContext(organizationId: string | null): UserAccessControlContext {
  return {
    organizationId,
    entitled: false,
    permissionGroup: null,
    ...ungoverned(),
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
 * The group governing `workspaceId` (which belongs to `organizationId`): the non-default group that
 * lists it, else the organization's default group, else `null` (unrestricted). It governs everyone
 * in the workspace except organization owners and admins acting for themselves; the workspace's
 * grants and each person's own apply on top.
 *
 * Callers gate on enterprise entitlement before invoking this and merge the env
 * allowlist afterwards.
 */
export async function resolveWorkspaceGroup(
  organizationId: string,
  workspaceId: string,
  executor: DbOrTx = db
): Promise<ResolvedPermissionGroup | null> {
  const [group] = await executor
    .select({
      id: permissionGroup.id,
      name: permissionGroup.name,
      isDefault: permissionGroup.isDefault,
      config: permissionGroup.config,
    })
    .from(permissionGroup)
    .leftJoin(
      permissionGroupWorkspace,
      and(
        eq(permissionGroupWorkspace.permissionGroupId, permissionGroup.id),
        eq(permissionGroupWorkspace.workspaceId, workspaceId)
      )
    )
    .where(
      and(
        eq(permissionGroup.organizationId, organizationId),
        or(eq(permissionGroup.isDefault, true), isNotNull(permissionGroupWorkspace.id))
      )
    )
    .orderBy(asc(permissionGroup.isDefault))
    .limit(1)
  if (!group) return null
  return {
    permissionGroupId: group.id,
    groupName: group.name,
    resolution: group.isDefault ? 'default' : 'workspace',
    config: parsePermissionGroupConfig(group.config),
  }
}

/**
 * The non-default group listing each of `workspaceIds`, by workspace; a workspace no such group
 * lists is absent.
 */
async function loadListingGroups(
  organizationId: string,
  workspaceIds: readonly string[],
  executor: DbOrTx
) {
  const rows = await executor
    .select({
      workspaceId: permissionGroupWorkspace.workspaceId,
      id: permissionGroup.id,
      name: permissionGroup.name,
      config: permissionGroup.config,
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
  return new Map(rows.map((row) => [row.workspaceId, row]))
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

  const [listing, defaultGroup, { exempt, grantItems }] = await Promise.all([
    loadListingGroups(organizationId, workspaceIds, db),
    resolveDefaultGroup(organizationId, db),
    loadAccessBeyondGroup(
      options.grants ? userId : null,
      organizationId,
      { kind: 'workspaces', workspaceIds: [...workspaceIds] },
      db
    ),
  ])
  const defaultConfig = defaultGroup?.config ?? null

  return new Map(
    workspaceIds.map((workspaceId) => {
      if (exempt) return [workspaceId, effectiveConfig(null, [])]
      const group = listing.get(workspaceId)
      return [
        workspaceId,
        effectiveConfig(
          group ? parsePermissionGroupConfig(group.config) : defaultConfig,
          accessGrantItemsForWorkspace(grantItems, workspaceId)
        ),
      ]
    })
  )
}

/**
 * Resolve the effective permission-group config for a user in the context of a
 * specific workspace: the group governing the workspace ({@link resolveWorkspaceGroup}), then the
 * workspace's grants, and the person's own there unless `options.grants` is false.
 *
 * Returns `null` (after env merge) when the workspace has no organization, the
 * organization isn't on an enterprise plan, no group governs the workspace, or the person is
 * exempt ({@link isExemptFromPermissionGroups}).
 *
 * The env-level integration allowlist is always merged last so self-hosted
 * deployments can constrain integrations without touching the DB.
 */
async function resolveUserAccessControlContextForOrganization(
  userId: string | null,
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

  const resolved = await loadGroupAndGrants(
    options.grants ? userId : null,
    organizationId,
    workspaceId,
    executor
  )

  return {
    organizationId,
    entitled: true,
    permissionGroup: resolved.group && {
      id: resolved.group.permissionGroupId,
      name: resolved.group.groupName,
      resolution: resolved.group.resolution,
    },
    ...permissionAccess(resolved, { userId, organizationId, workspaceId }),
  }
}

/**
 * Resolves Access Control from an organization ID obtained from an already
 * access-checked workspace. This function does not independently authorize the
 * user for the workspace; callers must establish that boundary first.
 *
 * `userId` is the person acting, whose own grants count when `options.grants` says so. Pass `null`
 * when no person acts, as for a workspace or organization API key: the workspace's group and
 * grants still apply.
 */
export async function resolveVerifiedUserAccessControlContext(
  userId: string | null,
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
  userId: string | null,
  workspaceId: string,
  options: PermissionResolutionOptions,
  executor?: DbOrTx
): Promise<PermissionGroupConfig | null> {
  return (await getUserPermissionAccess(userId, workspaceId, options, executor)).config
}

/** {@link getUserPermissionConfig} with the group the person's exemption lifted. */
export async function getUserPermissionAccess(
  userId: string | null,
  workspaceId: string,
  options: PermissionResolutionOptions,
  executor?: DbOrTx
): Promise<PermissionAccess> {
  if (!isHosted && !isAccessControlEnabled) {
    return ungoverned()
  }

  const workspace = await getWorkspaceWithOwner(workspaceId, {
    includeArchived: true,
    ...(executor ? { executor } : {}),
  })
  return resolveUserAccessControlContextForOrganization(
    userId,
    workspaceId,
    workspace?.organizationId ?? null,
    options,
    executor
  )
}

/**
 * Org-addressed variant of {@link getUserPermissionConfig}: a person's account-level config, for
 * an act outside any workspace (organization-level invitations, CLI and OAuth sign-in, an
 * organization chat). Non-default groups target specific workspaces and never gate
 * organization-level actions, so this resolves the organization's default group, which governs
 * everyone not covered by a workspace group, plus `userId`'s grants that apply everywhere. It
 * governs no organization owner or admin ({@link isExemptFromPermissionGroups}).
 *
 * `userId` is the person acting. Pass `null` when the act has no person behind it, or names the
 * organization rather than anyone in it: the default group then applies alone.
 */
export async function getUserPermissionConfigForOrganization(
  organizationId: string,
  userId: string | null,
  executor?: DbOrTx
): Promise<PermissionGroupConfig | null> {
  return (await getUserPermissionAccessForOrganization(organizationId, userId, executor)).config
}

/** {@link getUserPermissionConfigForOrganization} with the group the person's exemption lifted. */
export async function getUserPermissionAccessForOrganization(
  organizationId: string,
  userId: string | null,
  executor?: DbOrTx
): Promise<PermissionAccess> {
  if (!(await isOrganizationPermissionRegimeActive(organizationId, executor))) {
    return ungoverned()
  }
  return getEntitledOrganizationPermissionAccess(organizationId, userId, executor ?? db)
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

const SEARCH_API_ITEM_KEY = accessItemKey({ kind: 'api', id: 'search' })

/**
 * What a person may do with their own API keys, from their account-level config.
 *
 * `config` is the person's account-level config, as {@link getUserPermissionConfigForOrganization}
 * reads it: the organization's default group with the person's grants that apply everywhere. It
 * decides everything a personal key reaches (Knowledge Base for Search, Chat for the Assistant), and
 * the two grants read it too. A personal key belongs to no workspace, so no workspace group counts.
 *
 * - `searchApiGranted`: the account-level config turns on the Search API.
 * - `generalScopesGranted`: the account-level config allows API keys, or nothing restricts the
 *   account, so the person may create a personal key for the General API. This only decides who may
 *   create a key; each request with it is still checked against the group of the workspace it reaches.
 *
 * Where permission groups govern nothing, or the person is exempt from them
 * ({@link isExemptFromPermissionGroups}), both are granted, as every rule allows. Where they govern
 * and neither the default group nor a grant gives Search, it is not granted, so an organization
 * without a default group gives its members Search only through a grant. Callers establish
 * current membership first. Nothing is cached, so removing a group or grant applies to the next
 * request.
 */
export async function resolvePersonalKeyAccess(
  userId: string,
  organizationId: string,
  executor?: DbOrTx
): Promise<
  PermissionAccess & {
    searchApiGranted: boolean
    generalScopesGranted: boolean
  }
> {
  if (!(await isOrganizationPermissionRegimeActive(organizationId, executor))) {
    return {
      config: mergeEnvAllowlist(null),
      lifted: null,
      searchApiGranted: true,
      generalScopesGranted: true,
    }
  }
  const resolved = await loadGroupAndGrants(userId, organizationId, null, executor)
  const { group, grantItems, exempt } = resolved
  const accountConfig = applyAccessGrants(group?.config ?? null, grantItems).config
  return {
    ...permissionAccess(resolved, { userId, organizationId, workspaceId: null }),
    searchApiGranted:
      exempt ||
      (accountConfig
        ? accountConfig.allowSearchApi
        : grantItems.some((item) => item.targetKey === SEARCH_API_ITEM_KEY)),
    generalScopesGranted: !accountConfig || !capabilityDeniedBy('api_keys.manage', accountConfig),
  }
}

/** {@link getEntitledOrganizationPermissionAccess} for a caller that only reads the config. */
export async function getEntitledOrganizationPermissionConfig(
  organizationId: string,
  userId: string | null,
  executor: DbOrTx
): Promise<PermissionGroupConfig | null> {
  return (await getEntitledOrganizationPermissionAccess(organizationId, userId, executor)).config
}

/**
 * The organization-level permission access for an organization already known to
 * be governed — the second half of {@link getUserPermissionAccessForOrganization},
 * callable on a transaction executor.
 *
 * Callers MUST have established {@link isOrganizationPermissionRegimeActive}
 * first; this function does not re-check entitlement, and reading it as though
 * it did would apply an unentitled organization's stale default group.
 */
export async function getEntitledOrganizationPermissionAccess(
  organizationId: string,
  userId: string | null,
  executor: DbOrTx
): Promise<PermissionAccess> {
  const resolved = await loadGroupAndGrants(userId, organizationId, null, executor)
  return permissionAccess(resolved, { userId, organizationId, workspaceId: null })
}
