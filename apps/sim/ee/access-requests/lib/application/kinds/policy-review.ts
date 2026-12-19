import { workspace } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import {
  isAccessGrantMember,
  isOrganizationMember,
  readAccessGrantRecord,
} from '@/lib/access-grants/repository'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { accessGrantAppliesAt } from '@/lib/permission-groups/access-grants.server'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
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
  type AccessRequestScope,
  getAccessRequestTargetKey,
  isWorkspaceMembershipTarget,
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
    ...(state.choice ? { choice: state.choice } : {}),
  }
}

/**
 * The existing grant a `grant` outcome would add the requester to, and why it cannot when it
 * cannot. Approval never adds an item to a grant, so the grant must already give exactly the
 * requested item, still apply, and apply where the request was made: in its workspace, or for a
 * request made outside any workspace, everywhere. Approval never changes an existing person's end
 * date on it either, so a requester already on the grant is refused.
 */
async function readChosenGrant(
  executor: DbOrTx,
  row: StoredAccessRequest,
  targetKey: string,
  grantId: string
): Promise<{ grant: { id: string; name: string } | null; problem: string | null }> {
  const grant = await readAccessGrantRecord(row.organizationId, grantId, executor)
  if (!grant) return { grant: null, problem: 'The chosen grant no longer exists.' }
  const ref = { id: grant.id, name: grant.name }
  const problem = !grant.items.some((item) => item.key === targetKey)
    ? 'The chosen grant does not give the requested item.'
    : grant.endsAt && grant.endsAt <= new Date()
      ? 'The chosen grant has ended.'
      : !accessGrantAppliesAt(grant.appliesEverywhere ? null : grant.workspaceIds, row.workspaceId)
        ? 'The chosen grant does not apply where this request was made.'
        : (await isAccessGrantMember(executor, grant.id, row.requesterId))
          ? 'The requester is already on the chosen grant.'
          : null
  return { grant: ref, problem }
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
  const chosen = !grantOutcome
    ? { grant: null, problem: null }
    : !(await isOrganizationMember(executor, row.organizationId, row.requesterId))
      ? {
          grant: null,
          problem: 'Grants are only for organization members. Change the group instead.',
        }
      : outcomeChoice.grantId
        ? await readChosenGrant(
            executor,
            row,
            getAccessRequestTargetKey(target),
            outcomeChoice.grantId
          )
        : { grant: null, problem: null }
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
                : chosen.problem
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
    })
  )
  const common = {
    newLimitCredits: null,
    request,
    changes: policy.delta?.changes ?? [],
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
          grant: chosen.grant,
        }
  return { preview, policy }
}
