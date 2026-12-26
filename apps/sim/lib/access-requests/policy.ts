import { permissionSatisfies } from '@sim/platform-authz/workspace'
import type { AccessRequestContext } from '@/lib/access-requests/application/authorization'
import { getAccessRequestDeploymentUnavailableReason } from '@/lib/access-requests/catalog'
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
import { loadGroupAndGrants } from '@/lib/permission-groups/resolve.server'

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

/**
 * The requester's governing group at the request's place, and their grants there. The group alone
 * is what a `policy` approval changes; the requester has the group's config with those grants.
 */
export async function loadAccessRequestPolicy(
  executor: DbOrTx,
  context: AccessRequestContext,
  userId: string,
  entitledAtAdmission?: boolean
) {
  if (!context.organizationId) return { entitled: false, group: null, grantItems: [], limit: null }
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
  return {
    entitled,
    group: governing?.group ?? null,
    grantItems: governing?.grantItems ?? [],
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

/** Hard deployment ceilings remain unavailable regardless of the permission group. */
export async function evaluateAccessRequestTarget(
  executor: DbOrTx,
  context: AccessRequestContext,
  userId: string,
  scope: AccessRequestScope,
  target: AccessRequestTarget,
  catalog: AccessRequestCatalog,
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
  if (!canonical || !description || !isAccessRequestTargetInScope(canonical, scope, catalog))
    return unavailable('This item is unavailable in this context.')
  if (!context.organizationId)
    return unavailable('Access requests are available in organization workspaces.')
  const deploymentReason = getAccessRequestDeploymentUnavailableReason(canonical)
  if (deploymentReason) return unavailable(deploymentReason)
  if (!permissionSatisfies(context.role, description.minimumRole))
    return unavailable('Your workspace role does not permit this action.')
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
  if (!group)
    return { state: 'allowed' as const, reason: null, group: null, delta: null, limit: null }
  const held = applyAccessGrants(group.config, policy.grantItems).config ?? group.config
  const state = getPermissionGroupAccessState(canonical, held, catalog)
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
