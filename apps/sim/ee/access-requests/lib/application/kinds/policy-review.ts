import { workspace } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import { loadAccessRequestMembership } from '@/ee/access-requests/lib/application/authorization'
import {
  fingerprintOf,
  lockApproverAndRequester,
} from '@/ee/access-requests/lib/application/kinds/shared'
import type { AccessRequestKindReviewArgs } from '@/ee/access-requests/lib/application/kinds/types'
import { prepareAccessRequestPolicy } from '@/ee/access-requests/lib/application/prepare'
import type { AccessRequestActor } from '@/ee/access-requests/lib/application/principal'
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
  isWorkspaceMembershipTarget,
  type StoredAccessRequestTarget,
} from '@/ee/access-requests/lib/targets'
import type { AccessRequestPreview } from '@/ee/access-requests/lib/types'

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

/** A group-policy or member credit-cap apply's locks: {@link lockApproverAndRequester}. */
export async function lockPolicyReview(
  executor: DbTransaction,
  row: StoredAccessRequest,
  _target: StoredAccessRequestTarget,
  actor: AccessRequestActor
): Promise<undefined> {
  await lockApproverAndRequester(executor, row, actor)
  return undefined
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
  }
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
  const audience = policy.group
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
                : null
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
        }
  return { preview, policy }
}
