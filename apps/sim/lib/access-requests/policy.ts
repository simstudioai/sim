import { permissionSatisfies } from '@sim/platform-authz/workspace'
import type { AccessRequestContext } from '@/lib/access-requests/application/authorization'
import { getAccessRequestDeploymentUnavailableReason } from '@/lib/access-requests/catalog'
import { type AccessRequestedFor, requestedForRefusal } from '@/lib/access-requests/requested-for'
import type { AccessRequestScope, AccessRequestTarget } from '@/lib/access-requests/targets'
import {
  type AccessRequestCatalog,
  buildAccessRequestPolicyDelta,
  describeAccessRequestTarget,
  getPermissionGroupAccessState,
  isAccessRequestTargetInScope,
  validateAccessRequestTarget,
} from '@/lib/access-requests/targets'
import { isOrganizationOnEnterprisePlan } from '@/lib/billing/core/subscription'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import { getOrgMemberUsageLimit } from '@/lib/billing/organizations/member-limits'
import {
  loadWorkspaceBudgetTarget,
  readWorkspaceBudgetRow,
} from '@/lib/billing/organizations/workspace-budgets'
import { isAccessControlEnabled, isHosted } from '@/lib/core/config/env-flags'
import type { DbOrTx } from '@/lib/db/types'
import { applyAccessGrants } from '@/lib/permission-groups/access-grants'
import type { HeldAccessGrantItem } from '@/lib/permission-groups/access-grants.server'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import {
  loadGroupAndGrants,
  type ResolvedPermissionGroup,
} from '@/lib/permission-groups/resolve.server'

/**
 * The requester's effective member credit cap, by {@link getOrgMemberUsageLimit}'s rules; null
 * when no cap applies. `forUpdate` holds the organization default and the member's own row until
 * commit, so neither can change between the fingerprint check and the write that applies.
 */
export async function loadMemberLimit(
  executor: DbOrTx,
  organizationId: string,
  userId: string,
  forUpdate = false
) {
  const cap = await getOrgMemberUsageLimit(organizationId, userId, executor, { forUpdate })
  if (cap.limit === null || cap.source === 'none') return null
  return { source: cap.source, credits: dollarsToCredits(cap.limit) }
}

/** Whether a grant item reaches its person in every workspace, and outside them. */
const reachesEverywhere = (item: HeldAccessGrantItem) =>
  item.audience === 'people' && item.workspaceIds === null

/**
 * The config each audience a request can name already has, from the governing group and only the
 * grants that audience keeps: a workspace never counts anybody's own grants, and a person asking
 * for every workspace counts only what reaches them in all of them.
 */
function configsByRequestedFor(
  group: ResolvedPermissionGroup | null,
  grantItems: readonly HeldAccessGrantItem[]
): Record<AccessRequestedFor, PermissionGroupConfig> | null {
  if (!group) return null
  const withGrants = (items: readonly HeldAccessGrantItem[]) =>
    applyAccessGrants(group.config, items).config ?? group.config
  return {
    requester: withGrants(grantItems),
    requester_everywhere: withGrants(grantItems.filter(reachesEverywhere)),
    workspace: withGrants(grantItems.filter((item) => item.audience === 'workspaces')),
  }
}

/** The policy of a request no group can govern: outside an organization, or a budget request. */
export const NO_ACCESS_REQUEST_POLICY = {
  entitled: false,
  group: null,
  exempt: false,
  configs: null,
  everywhereKeys: [] as readonly string[],
  limit: null,
}

/**
 * The group governing the request's place, and what each audience has there. The group alone is
 * what a `policy` approval changes; grants add to it. `exempt` says the group does not govern the
 * requester, an organization owner or admin: they need nothing for themselves, while the workspace
 * they ask for still does. `everywhereKeys` are the items the requester's own grants give in every
 * workspace, which no one workspace's group can say.
 */
export async function loadAccessRequestPolicy(
  executor: DbOrTx,
  context: AccessRequestContext,
  userId: string,
  entitledAtAdmission?: boolean
) {
  if (!context.organizationId) return NO_ACCESS_REQUEST_POLICY
  const organizationId = context.organizationId
  const entitled =
    entitledAtAdmission !== false &&
    (isHosted
      ? await isOrganizationOnEnterprisePlan(organizationId, 'return-false', executor)
      : isAccessControlEnabled)
  const [governing, limit] = await Promise.all([
    entitled ? loadGroupAndGrants(userId, organizationId, context.workspaceId, executor) : null,
    isHosted ? loadMemberLimit(executor, organizationId, userId) : null,
  ])
  const group = governing?.group ?? governing?.lifted ?? null
  const grantItems = governing?.grantItems ?? []
  return {
    entitled,
    group,
    exempt: governing?.exempt ?? false,
    configs: configsByRequestedFor(group, grantItems),
    everywhereKeys: grantItems.filter(reachesEverywhere).map(({ targetKey }) => targetKey),
    limit,
  }
}

/**
 * A workspace budget request: requestable while the team workspace has a budget, and allowed
 * without one, since nothing then limits the workspace's runs to raise. Its admins alone reach
 * here, through the target's minimum role.
 */
async function evaluateWorkspaceBudgetTarget(
  executor: DbOrTx,
  organizationId: string,
  workspaceId: string | null
) {
  const result = (state: 'allowed' | 'requestable' | 'unavailable', reason: string | null) => ({
    state,
    reason,
    group: null,
    delta: null,
    limit: null,
  })
  const target =
    workspaceId && (await loadWorkspaceBudgetTarget(organizationId, workspaceId, { executor }))
  if (!workspaceId || !target || target.isMemberWorkspace)
    return result('unavailable', 'Only team workspaces can have a credit budget.')
  const budget = await readWorkspaceBudgetRow(executor, organizationId, workspaceId)
  return budget
    ? result('requestable', 'An organization administrator set this workspace’s credit budget.')
    : result('allowed', 'This workspace has no credit budget to raise.')
}

/**
 * Whether `requestedFor` already has the target, can ask for it, or neither. Hard deployment
 * ceilings remain unavailable regardless of the permission group.
 */
export async function evaluateAccessRequestTarget(
  executor: DbOrTx,
  context: AccessRequestContext,
  userId: string,
  scope: AccessRequestScope,
  target: AccessRequestTarget,
  catalog: AccessRequestCatalog,
  requestedFor: AccessRequestedFor,
  preloaded?: Awaited<ReturnType<typeof loadAccessRequestPolicy>>,
  includeDelta = true
) {
  const canonical = validateAccessRequestTarget(target, catalog)
  const description = canonical && describeAccessRequestTarget(canonical, catalog)
  const unavailable = (reason: string) => ({
    state: 'unavailable' as const,
    reason,
    group: null,
    delta: null,
    limit: null,
  })
  if (canonical && requestedFor === 'workspace' && scope.kind === 'organization')
    return unavailable('Request this from the workspace that needs it.')
  if (!canonical || !description || !isAccessRequestTargetInScope(canonical, scope, catalog))
    return unavailable('This item is unavailable in this context.')
  if (!context.organizationId)
    return unavailable('Access requests are available in organization workspaces.')
  const deploymentReason = getAccessRequestDeploymentUnavailableReason(canonical)
  if (deploymentReason) return unavailable(deploymentReason)
  if (!permissionSatisfies(context.role, description.minimumRole))
    return unavailable('Your workspace role does not permit this action.')
  const refusal = requestedForRefusal(requestedFor, context)
  if (refusal) return unavailable(refusal)
  if (canonical.kind === 'workspace_usage_limit')
    return evaluateWorkspaceBudgetTarget(executor, context.organizationId, context.workspaceId)
  const policy = preloaded ?? (await loadAccessRequestPolicy(executor, context, userId))
  if (canonical.kind === 'usage_limit') {
    if (!isHosted) return unavailable('Member credit limits are unavailable for this deployment.')
    const limit = policy.limit
    return {
      state: limit ? ('requestable' as const) : ('allowed' as const),
      reason: !limit
        ? null
        : limit.source === 'member'
          ? 'An organization administrator set your credit limit.'
          : 'Your organization sets a default credit limit.',
      group: null,
      delta: null,
      limit,
    }
  }
  if (!policy.entitled)
    return unavailable('Permission groups are unavailable for this organization.')
  const group = policy.group
  if (!group || !policy.configs || (policy.exempt && requestedFor !== 'workspace'))
    return { state: 'allowed' as const, reason: null, group: null, delta: null, limit: null }
  const state = getPermissionGroupAccessState(canonical, policy.configs[requestedFor], catalog)
  if (state === 'unavailable')
    return unavailable('Your organization does not allow requests for this item.')
  const delta = includeDelta
    ? buildAccessRequestPolicyDelta(canonical, group.config, catalog)
    : null
  return {
    state,
    reason: state === 'requestable' ? 'Restricted by your permission group.' : null,
    group,
    delta,
    limit: null,
  }
}
