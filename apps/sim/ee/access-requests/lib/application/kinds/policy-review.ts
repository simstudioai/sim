import { workspace } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { MAX_ACCESS_GRANT_ITEMS } from '@/lib/access-grants/constants'
import { type ExpandedAccessGrantItem, expandAccessGrantItems } from '@/lib/access-grants/items'
import {
  findPersonalAccessGrant,
  isAccessGrantMember,
  isAtPersonalAccessGrantCap,
  isOrganizationMember,
  PERSONAL_ACCESS_GRANT_CAP_MESSAGE,
  readAccessGrantRecord,
} from '@/lib/access-grants/repository'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { applyAccessGrants } from '@/lib/permission-groups/access-grants'
import { isAccessItemRestricted, parseAccessItemKey } from '@/lib/permission-groups/access-items'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import { loadGroupAndGrants } from '@/lib/permission-groups/place-access.server'
import { loadAccessRequestMembership } from '@/ee/access-requests/lib/application/authorization'
import { fingerprintOf } from '@/ee/access-requests/lib/application/kinds/shared'
import type { AccessRequestKindReviewArgs } from '@/ee/access-requests/lib/application/kinds/types'
import { prepareAccessRequestPolicy } from '@/ee/access-requests/lib/application/prepare'
import { loadAccessRequestGroupImpact } from '@/ee/access-requests/lib/impact'
import {
  evaluateAccessRequestTarget,
  loadAccessRequestPolicy,
  loadMemberLimit,
} from '@/ee/access-requests/lib/policy'
import { presentAccessRequest, type StoredAccessRequest } from '@/ee/access-requests/lib/repository'
import { requestableAccessRequestTargetSchema } from '@/ee/access-requests/lib/schemas'
import { isAccessRequestEnabled } from '@/ee/access-requests/lib/settings'
import {
  type AccessRequestCatalog,
  type AccessRequestScope,
  getAccessRequestTargetKey,
  isWorkspaceMembershipTarget,
  type PolicyAccessRequestTarget,
  type StoredAccessRequestTarget,
} from '@/ee/access-requests/lib/targets'
import type {
  AccessRequestOutcomeChoice,
  AccessRequestPreview,
} from '@/ee/access-requests/lib/types'

/**
 * Loads the deployment catalog a group-policy or credit-cap review evaluates against, before any
 * transaction opens.
 */
export async function preparePolicyReview(
  row: StoredAccessRequest,
  target: StoredAccessRequestTarget
) {
  if (isWorkspaceMembershipTarget(target))
    throw new OrchestrationError('internal', 'A membership request has no group policy')
  return { policy: await prepareAccessRequestPolicy(row, row.requesterId, target.kind) }
}

/**
 * Everything a group-policy or member credit-cap approval depends on. Both kinds evaluate the
 * requester's governing policy the same way, so they share one set.
 */
function policyFingerprintInputs(state: {
  row: StoredAccessRequest
  target: unknown
  membership: { membershipId: string; role: string } | null
  policy: Awaited<ReturnType<typeof evaluateAccessRequestTarget>>
  audienceRevision: string
  limit: Awaited<ReturnType<typeof loadMemberLimit>>
  enabled: boolean
  unavailableReason: string | null
  /** Only a `grant` outcome adds to the inputs, so a `policy` approval keeps its fingerprint. */
  choice: AccessRequestOutcomeChoice | null
  grantFingerprint: unknown
}) {
  return {
    requestId: state.row.id,
    status: state.row.status,
    target: state.target,
    membership: state.membership?.membershipId,
    role: state.membership?.role,
    groupId: state.policy.group?.permissionGroupId,
    config: state.policy.group?.config,
    changes: state.policy.delta?.changes,
    audience: state.audienceRevision,
    limit: state.limit,
    enabled: state.enabled,
    unavailableReason: state.unavailableReason,
    ...(state.choice ? { choice: state.choice, grant: state.grantFingerprint } : {}),
  }
}

/** What a `grant` outcome would give, as the preview shows it and the apply writes it. */
export interface GrantOutcomePlan {
  /** The existing grant chosen to add the requester to; null for their personal grant. */
  grant: { id: string; name: string } | null
  /** The item and its prerequisites, as the requester's personal grant stores them. */
  items: ExpandedAccessGrantItem[]
  /** Where it applies: the request's workspace, or everywhere for a request outside one. */
  places: { everywhere: boolean; workspaceIds: string[] }
  problem: string | null
  /** What the fingerprint binds, so a chosen grant edited after the preview is refused. */
  fingerprint: unknown
}

/**
 * Whether the requester can already use every item at the request's place, through their group or
 * grants there: the workspace they asked from, or their account-level access for a request made
 * outside any workspace.
 */
async function isAvailableToRequester(
  executor: DbOrTx,
  row: StoredAccessRequest,
  items: readonly ExpandedAccessGrantItem[]
): Promise<boolean> {
  const [group, held] = await loadGroupAndGrants(
    row.requesterId,
    row.organizationId,
    row.workspaceId,
    executor
  )
  const config = applyAccessGrants(group?.config ?? null, held).config
  if (!config) return true
  return items.every((entry) => {
    const item = parseAccessItemKey(entry.key)
    return item !== null && !isAccessItemRestricted(item, config)
  })
}

/**
 * Whether approval can give the requester the items on a personal grant: they are under the
 * personal-grant cap, or one of theirs at this place has room. Whichever end date the approver
 * picks is not known yet, so any of theirs here counts; approval itself rechecks with it.
 */
async function hasPersonalGrantRoom(
  executor: DbOrTx,
  row: StoredAccessRequest,
  items: readonly ExpandedAccessGrantItem[]
): Promise<boolean> {
  if (!(await isAtPersonalAccessGrantCap(executor, row.organizationId, row.requesterId)))
    return true
  const reusable = await findPersonalAccessGrant(
    executor,
    row.organizationId,
    row.requesterId,
    row.workspaceId,
    undefined,
    (itemKeys) =>
      itemKeys.length + items.filter((item) => !itemKeys.includes(item.key)).length <=
      MAX_ACCESS_GRANT_ITEMS
  )
  return reusable !== null
}

/**
 * What approving with the `grant` outcome would do. Without a chosen grant, the requester's
 * personal grant gives them the item and its prerequisites, in the request's workspace, or for a
 * request outside any workspace everywhere: in every workspace whose group marks the item
 * requestable, and outside workspaces. A chosen grant must already give exactly the requested
 * item, with only its prerequisites beside it, apply at exactly the request's place, still apply,
 * and not already name the requester: approval only adds them, so it never gives more than asked.
 */
async function planGrantOutcome(
  executor: DbOrTx,
  row: StoredAccessRequest,
  target: PolicyAccessRequestTarget,
  catalog: AccessRequestCatalog,
  grantId: string | null,
  now: Date
): Promise<GrantOutcomePlan> {
  const places = {
    everywhere: row.workspaceId === null,
    workspaceIds: row.workspaceId ? [row.workspaceId] : [],
  }
  const plan = (
    problem: string | null,
    extra: Partial<GrantOutcomePlan> = {}
  ): GrantOutcomePlan => ({
    grant: null,
    items: [],
    places,
    problem,
    fingerprint: null,
    ...extra,
  })
  if (!(await isOrganizationMember(executor, row.organizationId, row.requesterId)))
    return plan('Grants are only for organization members. Change the group instead.')
  let items: ExpandedAccessGrantItem[]
  try {
    items = expandAccessGrantItems([getAccessRequestTargetKey(target)], catalog, {
      limitedToWorkspaces: row.workspaceId !== null,
    })
  } catch (error) {
    if (error instanceof OrchestrationError && error.code === 'validation')
      return plan(error.message)
    throw error
  }
  if (!grantId) return plan(null, { items })
  const grant = await readAccessGrantRecord(row.organizationId, grantId, executor)
  if (!grant) return plan('The chosen grant no longer exists.', { items })
  const ref = { id: grant.id, name: grant.name }
  const given = grant.items.filter((item) => item.includedForKey === null).map((item) => item.key)
  const workspaceIds = [...grant.workspaceIds].sort()
  const exactPlace =
    row.workspaceId === null
      ? grant.appliesEverywhere
      : !grant.appliesEverywhere && workspaceIds.length === 1 && workspaceIds[0] === row.workspaceId
  const problem = grant.personalUserId
    ? 'The chosen grant is personal to someone; choose a shared grant.'
    : given.length !== 1 || given[0] !== items[0].key
      ? 'The chosen grant must give exactly the requested item.'
      : grant.endsAt && grant.endsAt <= now
        ? 'The chosen grant has ended.'
        : !exactPlace
          ? 'The chosen grant must apply exactly where this request was made.'
          : (await isAccessGrantMember(executor, grant.id, row.requesterId, now))
            ? 'The requester is already on the chosen grant.'
            : null
  return plan(problem, {
    grant: ref,
    items,
    places: { everywhere: grant.appliesEverywhere, workspaceIds },
    fingerprint: {
      grantId: grant.id,
      itemKeys: grant.items.map((item) => item.key).sort(),
      appliesEverywhere: grant.appliesEverywhere,
      workspaceIds,
      endsAt: grant.endsAt?.toISOString() ?? null,
    },
  })
}

/**
 * A group-policy or member credit-cap request as it stands. Checks the requester's present scope
 * before inspecting or modifying any governing policy. Given `lockingTx`, it locks the scope rows
 * and the governing policy in that transaction.
 */
export async function loadPolicyReview({
  executor: reader,
  row,
  prepared,
  choice,
  lockingTx,
  now = new Date(),
}: AccessRequestKindReviewArgs) {
  const executor = lockingTx ?? reader
  const forUpdate = Boolean(lockingTx)
  const request = await presentAccessRequest(executor, row)
  if (!prepared?.policy)
    throw new OrchestrationError('internal', 'Request preview preparation is missing')
  const scope: AccessRequestScope = row.workspaceId
    ? { kind: 'workspace', workspaceId: row.workspaceId }
    : { kind: 'organization', organizationId: row.organizationId }
  let canonicalWorkspaceValid = true
  if (row.workspaceId) {
    const query = executor
      .select({
        organizationId: workspace.organizationId,
        allowPersonalApiKeys: workspace.allowPersonalApiKeys,
      })
      .from(workspace)
      .where(and(eq(workspace.id, row.workspaceId), isNull(workspace.archivedAt)))
    const [canonical] = forUpdate ? await query.for('update').limit(1) : await query.limit(1)
    canonicalWorkspaceValid = Boolean(canonical && canonical.organizationId === row.organizationId)
  }
  const membership = canonicalWorkspaceValid
    ? await loadAccessRequestMembership(
        executor,
        row.requesterId,
        scope,
        row.organizationId,
        forUpdate
      )
    : null
  const context = {
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    membershipId: membership?.membershipId ?? '',
    role: membership?.role ?? ('read' as const),
  }
  if (lockingTx)
    await acquirePermissionGroupOrgLock(lockingTx, row.organizationId, {
      lockTimeoutAlreadyBounded: true,
    })
  const { catalog, entitled } = prepared.policy
  const currentPolicy = await loadAccessRequestPolicy(executor, context, row.requesterId, entitled)
  const target = requestableAccessRequestTargetSchema.parse(row.target)
  const policy = await evaluateAccessRequestTarget(
    executor,
    context,
    row.requesterId,
    scope,
    target,
    catalog,
    currentPolicy
  )
  const enabled = await isAccessRequestEnabled(row.organizationId, executor)
  const outcomeChoice = target.kind === 'usage_limit' ? null : (choice ?? null)
  if (outcomeChoice?.grantId && outcomeChoice.outcome !== 'grant')
    throw new OrchestrationError('validation', 'A grant can only be chosen for the grant outcome')
  const grantOutcome = outcomeChoice?.outcome === 'grant'
  const grantPlan =
    grantOutcome && target.kind !== 'usage_limit' && target.kind !== 'workspace_usage_limit'
      ? await planGrantOutcome(executor, row, target, catalog, outcomeChoice.grantId, now)
      : null
  const alreadyAvailable =
    grantPlan !== null &&
    !grantPlan.problem &&
    (await isAvailableToRequester(executor, row, grantPlan.items))
  const personalGrantFull =
    grantPlan !== null &&
    !grantPlan.problem &&
    !grantPlan.grant &&
    !alreadyAvailable &&
    !(await hasPersonalGrantRoom(executor, row, grantPlan.items))
  const audience =
    policy.group && !grantOutcome
      ? await loadAccessRequestGroupImpact(
          executor,
          row.organizationId,
          policy.group.permissionGroupId
        )
      : {
          impact: {
            memberCount: 1,
            workspaceCount: row.workspaceId ? 1 : 0,
            workspaceNames: [],
            truncated: false,
          },
          revision: '',
        }
  const limit =
    target.kind === 'usage_limit'
      ? await loadMemberLimit(executor, row.organizationId, row.requesterId, forUpdate)
      : null
  const unavailableReason =
    row.status !== 'pending'
      ? 'This request has already been resolved.'
      : !enabled
        ? 'Access requests are turned off for this organization.'
        : !membership || membership.membershipId !== row.membershipId
          ? 'The requester’s membership changed. Ask them to send a new request.'
          : policy.state === 'unavailable'
            ? policy.reason
            : target.kind !== 'usage_limit' && policy.group?.permissionGroupId !== row.groupId
              ? 'The governing permission group changed. Ask the requester to send a new request.'
              : target.kind === 'usage_limit' && !limit
                ? 'The requester no longer has a member credit cap.'
                : (grantPlan?.problem ??
                  (personalGrantFull ? PERSONAL_ACCESS_GRANT_CAP_MESSAGE : null))
  const fingerprint = fingerprintOf(
    policyFingerprintInputs({
      row,
      target,
      membership,
      policy,
      audienceRevision: audience.revision,
      limit,
      enabled,
      unavailableReason,
      choice: grantOutcome ? outcomeChoice : null,
      grantFingerprint: grantPlan ? { plan: grantPlan.fingerprint, alreadyAvailable } : null,
    })
  )
  const common = {
    newLimitCredits: null,
    request,
    /** A `grant` outcome changes no group, so it proposes and records no group changes. */
    changes: grantOutcome ? [] : (policy.delta?.changes ?? []),
    impact: audience.impact,
    fingerprint,
    canApply: !unavailableReason,
    unavailableReason,
  }
  const preview: AccessRequestPreview =
    target.kind === 'usage_limit'
      ? {
          ...common,
          resolutionKind: 'usage_limit',
          group: null,
          currentLimitCredits: limit?.credits ?? null,
        }
      : {
          ...common,
          resolutionKind: 'permission',
          group: policy.group
            ? { id: policy.group.permissionGroupId, name: policy.group.groupName }
            : null,
          currentLimitCredits: null,
          outcome: outcomeChoice?.outcome ?? 'policy',
          grant: grantPlan?.grant ?? null,
          grantPlaces: grantPlan?.places ?? null,
          alreadyAvailable,
        }
  return { preview, policy, grantPlan }
}
