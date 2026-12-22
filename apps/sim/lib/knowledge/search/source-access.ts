import { type Principal, requirePrincipalSubjectUserId } from '@sim/auth/principal'
import type { DbOrTx } from '@/lib/db/types'
import {
  listOrganizationSearchApprovals,
  requireOrganizationSearchApproval,
} from '@/lib/knowledge/search/integration-policy'
import {
  LIVE_SEARCH_PROVIDER_IDS,
  type LiveSearchProviderId,
} from '@/lib/knowledge/search/live-provider-catalog'
import { CAPABILITY_RULES, refuseCapability } from '@/lib/permission-groups/capabilities'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

/**
 * Whose Search it is. `grants` is whether they are the person acting: a run that only stands in
 * for them, such as a schedule, follows the default group alone.
 */
export interface SearchViewer {
  userId: string
  grants: boolean
}

export function searchViewer(principal: Principal): SearchViewer {
  // actorless-unsupported: Search over connected accounts belongs to a person; a caller without one is refused here.
  const userId = requirePrincipalSubjectUserId(principal)
  return { userId, grants: principalHoldsGrants(principal, userId) }
}

/** Reads the organization-level config, so the answer is the same inside a workspace. */
async function loadSourcePolicy(
  organizationId: string,
  viewer: SearchViewer,
  executor?: DbOrTx
): Promise<(source: string) => boolean> {
  const config = await getUserPermissionConfigForOrganization(
    organizationId,
    viewer.grants ? viewer.userId : null,
    executor
  )
  // permission-group-enforced: search.sources - decided per source, so no operation can declare it
  return (source) => config !== null && CAPABILITY_RULES['search.sources'].deniedBy(config, source)
}

interface SearchSourceAccess {
  approved: boolean
  /** Whether permission groups keep it from this person, whatever the organization approved. */
  withheld: boolean
}

/** Both halves of the decision, for the one screen that shows an administrator which applies. */
export async function listSearchSourceAccess(
  organizationId: string,
  viewer: SearchViewer,
  executor?: DbOrTx
): Promise<ReadonlyMap<string, SearchSourceAccess>> {
  const [approvals, isWithheld] = await Promise.all([
    listOrganizationSearchApprovals(organizationId, executor),
    loadSourcePolicy(organizationId, viewer, executor),
  ])
  return new Map(
    [...approvals].map(([source, approved]) => [source, { approved, withheld: isWithheld(source) }])
  )
}

/**
 * Which sources this person can use: the organization's approvals, with each source the default
 * group withholds and no grant gives them turned off. Everything a member does reads this; only
 * setting sources up reads the approvals alone.
 */
export async function listUsableSearchSources(
  organizationId: string,
  viewer: SearchViewer,
  executor?: DbOrTx
): Promise<ReadonlyMap<string, boolean>> {
  const access = await listSearchSourceAccess(organizationId, viewer, executor)
  return new Map(
    [...access].map(([source, { approved, withheld }]) => [source, approved && !withheld])
  )
}

/** The sources permission groups keep from this person, for filtering stored Search documents. */
export async function listWithheldSearchSources(
  organizationId: string,
  viewer: SearchViewer
): Promise<LiveSearchProviderId[]> {
  const isWithheld = await loadSourcePolicy(organizationId, viewer)
  return LIVE_SEARCH_PROVIDER_IDS.filter(isWithheld)
}

/** Throws unless the organization approved the source and this person can use it. */
export async function requireUsableSearchSource(
  organizationId: string,
  viewer: SearchViewer,
  source: string
): Promise<void> {
  await requireOrganizationSearchApproval(organizationId, source)
  await requireSearchSourceNotWithheld(organizationId, viewer, source)
}

/**
 * Throws only when permission groups withhold the source from this person. For connecting an
 * account that workflows can use too, which the organization's Search approval does not govern.
 */
export async function requireSearchSourceNotWithheld(
  organizationId: string,
  viewer: SearchViewer,
  source: string
): Promise<void> {
  const isWithheld = await loadSourcePolicy(organizationId, viewer)
  if (isWithheld(source)) refuseCapability('search.sources')
}
