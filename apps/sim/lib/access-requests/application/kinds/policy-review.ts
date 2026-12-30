import { permissionAccessRequest, workspace } from '@sim/db/schema'
import { permissionSatisfies } from '@sim/platform-authz/workspace'
import { and, asc, eq, isNull } from 'drizzle-orm'
import {
  MAX_ACCESS_GRANT_ITEMS,
  MAX_ACCESS_GRANTS_PER_ORGANIZATION,
} from '@/lib/access-grants/constants'
import { expandAccessGrantItems, type ExpandedAccessGrantItem } from '@/lib/access-grants/items'
import {
  findPersonalAccessGrant,
  findRequestedWorkspaceGrant,
  isAtPersonalAccessGrantCap,
  isAtSharedAccessGrantCap,
  isOrganizationMember,
  PERSONAL_ACCESS_GRANT_CAP_MESSAGE,
} from '@/lib/access-grants/repository'
import {
  loadAccessRequestMembership,
  organizationMembershipId,
} from '@/lib/access-requests/application/authorization'
import { fingerprintOf } from '@/lib/access-requests/application/kinds/shared'
import type { AccessRequestKindReviewArgs } from '@/lib/access-requests/application/kinds/types'
import { prepareAccessRequestPolicy } from '@/lib/access-requests/application/prepare'
import { loadAccessRequestGroupImpact, loadWorkspaceImpact } from '@/lib/access-requests/impact'
import {
  evaluateAccessRequestTarget,
  loadAccessRequestPolicy,
  loadMemberLimit,
} from '@/lib/access-requests/policy'
import {
  pendingEntryCondition,
  presentAccessRequest,
  type StoredAccessRequest,
} from '@/lib/access-requests/repository'
import {
  type AccessRequestedFor,
  effectiveRequestedFor,
  isWorkspaceOnlyTarget,
} from '@/lib/access-requests/requested-for'
import {
  type AccessRequestApplyOutcome,
  requestableAccessRequestTargetSchema,
} from '@/lib/access-requests/schemas'
import { isAccessRequestEnabled } from '@/lib/access-requests/settings'
import {
  type AccessRequestCatalog,
  type AccessRequestScope,
  getAccessRequestTargetKey,
  isWorkspaceMembershipTarget,
  type PolicyAccessRequestTarget,
  type StoredAccessRequestTarget,
} from '@/lib/access-requests/targets'
import type { AccessRequestOutcomeChoice, AccessRequestPreview } from '@/lib/access-requests/types'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'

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
  /** Everyone a workspace entry decides together, so one who joins or withdraws is noticed. */
  entry: readonly string[] | null
  /** Only a grant outcome adds to the inputs, so a `policy` approval keeps its fingerprint. */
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
    ...(state.entry ? { entry: state.entry } : {}),
    ...(state.choice ? { choice: state.choice, grant: state.grantFingerprint } : {}),
  }
}

/** The outcomes that can work for an item asked for in a place, in the order they are offered. */
function availableOutcomes(
  row: StoredAccessRequest,
  target: PolicyAccessRequestTarget,
  catalog: AccessRequestCatalog
): AccessRequestApplyOutcome[] {
  if (!row.workspaceId) return ['grant', 'policy']
  return isWorkspaceOnlyTarget(target, catalog)
    ? ['workspace_grant', 'policy']
    : ['grant', 'workspace_grant', 'policy']
}

/** What a grant outcome would give, as the preview shows it and the apply writes it. */
export interface GrantOutcomePlan {
  /** The item and its prerequisites, as the grant stores them. */
  items: ExpandedAccessGrantItem[]
  /** Where it applies: one workspace, or everywhere. */
  places: { appliesEverywhere: boolean; workspaceIds: string[] }
  /** For a `grant` outcome, the requests whose person does not have the item there yet. */
  recipients: StoredAccessRequest[]
  /** Everyone it would give the item to already has it there. */
  alreadyAvailable: boolean
  problem: string | null
}

const fitsItems = (items: readonly ExpandedAccessGrantItem[]) => (itemKeys: readonly string[]) =>
  itemKeys.length + items.filter((item) => !itemKeys.includes(item.key)).length <=
  MAX_ACCESS_GRANT_ITEMS

/**
 * Whether approval can give the requester the items on a personal grant: they are under the
 * personal-grant cap, or one of theirs at this place has room. Whichever end date the approver
 * picks is not known yet, so any of theirs here counts; approval itself rechecks with it.
 */
async function hasPersonalGrantRoom(
  executor: DbOrTx,
  row: StoredAccessRequest,
  workspaceId: string | null,
  items: readonly ExpandedAccessGrantItem[]
): Promise<boolean> {
  if (!(await isAtPersonalAccessGrantCap(executor, row.organizationId, row.requesterId)))
    return true
  const reusable = await findPersonalAccessGrant(
    executor,
    row.organizationId,
    row.requesterId,
    workspaceId,
    undefined,
    fitsItems(items)
  )
  return reusable !== null
}

/** {@link hasPersonalGrantRoom} for the workspace's own grant and the organization's grant cap. */
async function hasWorkspaceGrantRoom(
  executor: DbOrTx,
  organizationId: string,
  workspaceId: string,
  items: readonly ExpandedAccessGrantItem[]
): Promise<boolean> {
  if (!(await isAtSharedAccessGrantCap(executor, organizationId))) return true
  const reusable = await findRequestedWorkspaceGrant(
    executor,
    organizationId,
    workspaceId,
    undefined,
    fitsItems(items)
  )
  return reusable !== null
}

const WORKSPACE_GRANT_CAP_MESSAGE = `The organization already holds ${MAX_ACCESS_GRANTS_PER_ORGANIZATION} grants, the most it may hold. Delete one, or change the group instead.`

/**
 * What approving with a grant outcome would do. `grant` gives each of `requests`' people the item
 * and its prerequisites on their personal grant, in the request's workspace or everywhere: in
 * every workspace whose group marks the item requestable, and outside workspaces.
 * `workspace_grant` gives them to the workspace. Whoever already has the item there, by another
 * grant for example, is given nothing, so nothing about a grant can stand in the way.
 */
async function planGrantOutcome(
  executor: DbOrTx,
  row: StoredAccessRequest,
  requests: readonly StoredAccessRequest[],
  target: PolicyAccessRequestTarget,
  catalog: AccessRequestCatalog,
  choice: AccessRequestOutcomeChoice,
  hasAlready: (request: StoredAccessRequest, requestedFor: AccessRequestedFor) => Promise<boolean>
): Promise<GrantOutcomePlan> {
  const toWorkspace = choice.outcome === 'workspace_grant'
  const appliesEverywhere = !toWorkspace && choice.appliesIn === 'everywhere'
  const plan: GrantOutcomePlan = {
    items: [],
    places: {
      appliesEverywhere,
      workspaceIds: row.workspaceId && !appliesEverywhere ? [row.workspaceId] : [],
    },
    recipients: [],
    alreadyAvailable: false,
    problem: null,
  }
  if (!availableOutcomes(row, target, catalog).includes(choice.outcome))
    return {
      ...plan,
      problem: toWorkspace
        ? 'This request was not made in a workspace, so no workspace can be given it.'
        : 'Only automated runs use this item, and they never use a person’s grant. Give it to the workspace instead.',
    }
  if (!row.workspaceId && !appliesEverywhere)
    return {
      ...plan,
      problem: 'This request was not made in a workspace, so it can only apply everywhere.',
    }
  if (toWorkspace) {
    if (await hasAlready(row, 'workspace')) return { ...plan, alreadyAvailable: true }
  } else {
    const reach = appliesEverywhere && row.workspaceId ? 'requester_everywhere' : 'requester'
    for (const request of requests)
      if (!(await hasAlready(request, reach))) plan.recipients.push(request)
    if (requests.length > 0 && plan.recipients.length === 0)
      return { ...plan, alreadyAvailable: true }
    for (const request of plan.recipients)
      if (!(await isOrganizationMember(executor, row.organizationId, request.requesterId)))
        return {
          ...plan,
          problem:
            'Personal grants are only for organization members. Give the workspace a grant or change the group instead.',
        }
  }
  try {
    plan.items = expandAccessGrantItems([getAccessRequestTargetKey(target)], catalog, {
      audience: toWorkspace ? 'workspaces' : 'people',
      limitedToWorkspaces: !appliesEverywhere,
    })
  } catch (error) {
    if (error instanceof OrchestrationError && error.code === 'validation')
      return { ...plan, problem: error.message }
    throw error
  }
  if (toWorkspace && row.workspaceId) {
    if (!(await hasWorkspaceGrantRoom(executor, row.organizationId, row.workspaceId, plan.items)))
      plan.problem = WORKSPACE_GRANT_CAP_MESSAGE
    return plan
  }
  for (const request of plan.recipients)
    if (
      !(await hasPersonalGrantRoom(
        executor,
        request,
        appliesEverywhere ? null : row.workspaceId,
        plan.items
      ))
    )
      plan.problem = PERSONAL_ACCESS_GRANT_CAP_MESSAGE
  return plan
}

/** Everyone's open request for the item in the workspace, oldest first. */
async function loadPendingEntry(
  executor: DbOrTx,
  row: StoredAccessRequest,
  workspaceId: string,
  target: StoredAccessRequestTarget,
  catalog: AccessRequestCatalog,
  forUpdate: boolean
): Promise<StoredAccessRequest[]> {
  const query = executor
    .select()
    .from(permissionAccessRequest)
    .where(
      pendingEntryCondition(
        { organizationId: row.organizationId, workspaceId, targetKey: row.targetKey },
        isWorkspaceOnlyTarget(target, catalog)
      )
    )
    .orderBy(asc(permissionAccessRequest.createdAt), asc(permissionAccessRequest.id))
  return forUpdate ? query.for('update') : query
}

/** Whether a requester's present membership is the one they filed with. */
function isFiledMembership(
  row: StoredAccessRequest,
  membership: { membershipId: string; organizationMemberId: string | null }
): boolean {
  return row.requestedFor === 'requester_everywhere'
    ? membership.organizationMemberId !== null &&
        organizationMembershipId(membership.organizationMemberId) === row.membershipId
    : membership.membershipId === row.membershipId
}

/**
 * A group-policy or member credit-cap request as it stands. Checks the requester's present scope
 * before inspecting or modifying any governing policy. Given `lockingTx`, it locks the scope rows
 * and the governing policy in that transaction.
 *
 * People asking for a workspace are decided together: `requests` are the ones still in the place
 * and under the group they filed from, and `stale` the rest, which a decision closes. The entry is
 * approvable while any of its requests is current.
 */
export async function loadPolicyReview({
  executor: reader,
  row,
  prepared,
  choice,
  lockingTx,
}: AccessRequestKindReviewArgs) {
  const executor = lockingTx ?? reader
  const forUpdate = Boolean(lockingTx)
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
  const { catalog, entitled } = prepared.policy
  const target = requestableAccessRequestTargetSchema.parse(row.target)
  const requestedFor = effectiveRequestedFor(row.requestedFor, target, catalog)
  const entry =
    requestedFor === 'workspace' && row.workspaceId && row.status === 'pending'
      ? await loadPendingEntry(executor, row, row.workspaceId, target, catalog, forUpdate)
      : [row]
  const memberships = new Map<string, Awaited<ReturnType<typeof loadAccessRequestMembership>>>()
  if (canonicalWorkspaceValid)
    for (const { id, requesterId } of entry)
      memberships.set(
        id,
        await loadAccessRequestMembership(
          executor,
          requesterId,
          scope,
          row.organizationId,
          forUpdate
        )
      )
  const isCurrentMember = (request: StoredAccessRequest) => {
    const membership = memberships.get(request.id)
    return Boolean(membership && isFiledMembership(request, membership))
  }
  /** Whoever the entry is reviewed as: the request opened, unless only a joined one is current. */
  const lead = isCurrentMember(row) ? row : (entry.find(isCurrentMember) ?? row)
  const membership = memberships.get(lead.id) ?? null
  const contextOf = (request: StoredAccessRequest) => {
    const held = memberships.get(request.id)
    const role = held?.role ?? ('read' as const)
    return {
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      membershipId: held?.membershipId ?? '',
      organizationMemberId: held?.organizationMemberId ?? null,
      /** The approver gives it to the workspace, whatever the requester may still do there. */
      role:
        requestedFor === 'workspace' && !permissionSatisfies(role, 'write')
          ? ('write' as const)
          : role,
    }
  }
  const context = contextOf(lead)
  if (lockingTx)
    await acquirePermissionGroupOrgLock(lockingTx, row.organizationId, {
      lockTimeoutAlreadyBounded: true,
    })
  const currentPolicy = await loadAccessRequestPolicy(executor, context, lead.requesterId, entitled)
  const policy = await evaluateAccessRequestTarget(
    executor,
    context,
    lead.requesterId,
    scope,
    target,
    catalog,
    requestedFor,
    currentPolicy
  )
  const isCurrent = (request: StoredAccessRequest) =>
    isCurrentMember(request) &&
    (target.kind === 'usage_limit' || policy.group?.permissionGroupId === request.groupId)
  const requests = entry.filter(isCurrent)
  const stale = entry.filter((request) => !isCurrent(request))
  const enabled = await isAccessRequestEnabled(row.organizationId, executor)
  const outcome = target.kind === 'usage_limit' ? null : (choice?.outcome ?? 'policy')
  const grantOutcome = outcome === 'grant' || outcome === 'workspace_grant'
  if (choice?.appliesIn && outcome !== 'grant')
    throw new OrchestrationError('validation', 'Where access applies is only for a person’s grant')
  const outcomeChoice: AccessRequestOutcomeChoice | null = outcome && {
    outcome,
    ...(outcome === 'grant'
      ? {
          appliesIn:
            choice?.appliesIn ??
            (row.workspaceId && requestedFor !== 'requester_everywhere'
              ? 'workspace'
              : 'everywhere'),
        }
      : {}),
  }
  const hasAlready = async (request: StoredAccessRequest, reach: AccessRequestedFor) => {
    if (reach === 'workspace' && requestedFor === 'workspace') return policy.state === 'allowed'
    const evaluated = await evaluateAccessRequestTarget(
      executor,
      contextOf(request),
      request.requesterId,
      scope,
      target,
      catalog,
      reach,
      request.requesterId === lead.requesterId
        ? currentPolicy
        : await loadAccessRequestPolicy(executor, contextOf(request), request.requesterId, entitled)
    )
    /** This workspace's group allowing it says nothing of the person's other workspaces. */
    return (
      evaluated.state === 'allowed' &&
      (reach !== 'requester_everywhere' || Boolean(evaluated.delta?.changes.length))
    )
  }
  const grantPlan =
    grantOutcome &&
    outcomeChoice &&
    policy.state !== 'unavailable' &&
    target.kind !== 'usage_limit' &&
    target.kind !== 'workspace_usage_limit'
      ? await planGrantOutcome(executor, row, requests, target, catalog, outcomeChoice, hasAlready)
      : null
  const audience =
    outcome === 'workspace_grant' && row.workspaceId
      ? { impact: await loadWorkspaceImpact(executor, row.workspaceId), revision: '' }
      : policy.group && !grantOutcome
        ? await loadAccessRequestGroupImpact(
            executor,
            row.organizationId,
            policy.group.permissionGroupId
          )
        : {
            impact: {
              memberCount: Math.max(requests.length, 1),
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
        ? 'Access requests are paused for this organization.'
        : !isCurrentMember(lead)
          ? 'The requester’s membership changed. Ask them to send a new request.'
          : policy.state === 'unavailable'
            ? policy.reason
            : requests.length === 0
              ? 'The governing permission group changed. Ask the requester to send a new request.'
              : target.kind === 'usage_limit' && !limit
                ? 'The requester no longer has a member credit limit.'
                : (grantPlan?.problem ?? null)
  const fingerprint = fingerprintOf(
    policyFingerprintInputs({
      row,
      target,
      membership,
      entry: requestedFor === 'workspace' ? requests.map((request) => request.id).sort() : null,
      policy,
      audienceRevision: audience.revision,
      limit,
      enabled,
      unavailableReason,
      choice: grantOutcome ? outcomeChoice : null,
      grantFingerprint: grantPlan
        ? {
            alreadyAvailable: grantPlan.alreadyAvailable,
            ...(grantPlan.recipients.length < requests.length
              ? { recipients: grantPlan.recipients.map((request) => request.id) }
              : {}),
          }
        : null,
    })
  )
  const common = {
    newLimitCredits: null,
    request: { ...(await presentAccessRequest(executor, row, true)), requestedFor },
    /** A grant outcome changes no group, so it proposes and records no group changes. */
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
          outcome: outcome ?? 'policy',
          outcomes:
            target.kind === 'workspace_usage_limit' ? [] : availableOutcomes(row, target, catalog),
          appliesIn: outcomeChoice?.appliesIn ?? null,
          grant: null,
          grantPlaces: grantPlan?.places ?? null,
          grantItems:
            grantPlan?.items.map(({ key, label, includedForKey }) => ({
              key,
              label,
              includedForKey,
            })) ?? null,
          alreadyAvailable: grantPlan?.alreadyAvailable ?? false,
        }
  return { preview, policy, grantPlan, requests, stale }
}
