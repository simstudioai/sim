import { createHash } from 'node:crypto'
import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { permissionAccessRequest, permissionGroup, workspace } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { creditsToDollars } from '@/lib/billing/credits/conversion'
import { setOrgMemberUsageLimit } from '@/lib/billing/organizations/member-limits'
import type { WorkspaceUseCaseAuditEntry } from '@/lib/core/application/authorized-workspace-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isRetryableTransactionError } from '@/lib/db/transaction'
import type { DbTransaction } from '@/lib/db/types'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import { reconcileWorkspacePermissionCredentials } from '@/lib/workspaces/permissions/management-store'
import { WorkspaceMembershipInvitationsChangedError } from '@/lib/workspaces/permissions/membership-store'
import { loadAccessRequestMembership } from '@/ee/access-requests/lib/application/authorization'
import { defineAuthorizedAccessRequestAdministrationUseCase } from '@/ee/access-requests/lib/application/authorized-use-case'
import {
  applyMembershipRequest,
  assertNotPartyToRequest,
  loadMembershipPreview,
  lockMembershipRequest,
} from '@/ee/access-requests/lib/application/membership-review'
import { accessRequestOperations } from '@/ee/access-requests/lib/application/operations'
import {
  type PreparedAccessRequestPolicy,
  prepareAccessRequestPolicy,
} from '@/ee/access-requests/lib/application/prepare'
import { actingUserId } from '@/ee/access-requests/lib/application/principal'
import { WORKSPACE_MEMBERSHIP_REQUEST_EXPIRED_REASON } from '@/ee/access-requests/lib/constants'
import { decideAccessRequestsTx, isAccessRequestExpired } from '@/ee/access-requests/lib/filing'
import { loadAccessRequestGroupImpact } from '@/ee/access-requests/lib/impact'
import {
  evaluateAccessRequestTarget,
  loadAccessRequestPolicy,
  loadMemberLimit,
} from '@/ee/access-requests/lib/policy'
import {
  loadStoredAccessRequest,
  presentAccessRequest,
  readAccessRequestTarget,
  type StoredAccessRequest,
} from '@/ee/access-requests/lib/repository'
import {
  type AccessRequestDecision,
  requestableAccessRequestTargetSchema,
  storedAccessRequestDecisionSchema,
  storedAccessRequestTargetSchema,
} from '@/ee/access-requests/lib/schemas'
import { isAccessRequestEnabled } from '@/ee/access-requests/lib/settings'
import {
  type AccessRequestScope,
  isWorkspaceMembershipTarget,
} from '@/ee/access-requests/lib/targets'
import type {
  AccessRequestPreview,
  AccessRequestRecord,
  ResolveAccessRequestDecision,
} from '@/ee/access-requests/lib/types'

interface ReviewInput {
  organizationId: string
  requestId: string
}
interface ResolveInput extends ReviewInput {
  decision: ResolveAccessRequestDecision
}
const organizationScope = (input: ReviewInput): AccessRequestScope => ({
  kind: 'organization',
  organizationId: input.organizationId,
})

/**
 * Checks the requester's present scope before inspecting or modifying any governing policy.
 * Given `lockingTx`, it locks the scope rows and the governing policy in that transaction.
 */
async function loadReviewPreview(
  row: StoredAccessRequest,
  prepared: PreparedAccessRequestPolicy | null,
  lockingTx?: DbTransaction
) {
  const executor = lockingTx ?? db
  const forUpdate = Boolean(lockingTx)
  const request = await presentAccessRequest(executor, row)
  if (row.status === 'fulfilled' && row.decision) {
    const parsed = storedAccessRequestDecisionSchema.safeParse(row.decision)
    if (!parsed.success) throw new OrchestrationError('not_found', 'Access request not found')
    const snapshot = parsed.data
    const common = {
      request,
      changes: snapshot.changes,
      impact: snapshot.impact,
      fingerprint: snapshot.fingerprint,
      canApply: false,
      unavailableReason: 'This request has already been fulfilled.',
      newLimitCredits: snapshot.newLimitCredits,
    }
    const preview: AccessRequestPreview =
      snapshot.resolutionKind === 'usage_limit'
        ? {
            ...common,
            resolutionKind: 'usage_limit',
            group: null,
            currentLimitCredits: snapshot.currentLimitCredits,
          }
        : snapshot.resolutionKind === 'workspace_membership' && snapshot.membership
          ? {
              ...common,
              resolutionKind: 'workspace_membership',
              group: null,
              currentLimitCredits: null,
              membership: snapshot.membership,
            }
          : {
              ...common,
              resolutionKind: 'permission',
              group: snapshot.group,
              currentLimitCredits: null,
            }
    return { preview, policy: null }
  }
  if (!prepared) throw new OrchestrationError('internal', 'Request preview preparation is missing')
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
  const catalog = prepared.catalog
  const currentPolicy = await loadAccessRequestPolicy(
    executor,
    context,
    row.requesterId,
    prepared.entitled
  )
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
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify({
        requestId: row.id,
        status: row.status,
        target,
        membership: membership?.membershipId,
        role: membership?.role,
        groupId: policy.group?.permissionGroupId,
        config: policy.group?.config,
        changes: policy.delta?.changes,
        audience: audience.revision,
        limit,
        enabled,
        unavailableReason,
      })
    )
    .digest('hex')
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

function isFulfilledSnapshot(row: StoredAccessRequest): boolean {
  return row.status === 'fulfilled' && Boolean(row.decision)
}

/**
 * Loads the deployment catalog a group-policy or credit-cap review evaluates against. A fulfilled
 * request reads its stored snapshot and a membership request reads no group policy, so neither
 * needs one.
 */
function preparePolicyReview(row: StoredAccessRequest) {
  if (isFulfilledSnapshot(row)) return null
  const target = readAccessRequestTarget(row)
  if (isWorkspaceMembershipTarget(target)) return null
  return prepareAccessRequestPolicy(row, row.requesterId, target.kind)
}

export const previewAccessRequest = defineAuthorizedAccessRequestAdministrationUseCase({
  operation: accessRequestOperations.preview,
  scope: organizationScope,
  prepare: async ({ input }) => {
    const row = await loadStoredAccessRequest(db, input.organizationId, input.requestId)
    return preparePolicyReview(row)
  },
  async execute({ input, actor, executor, prepared }) {
    const row = await loadStoredAccessRequest(executor, input.organizationId, input.requestId)
    const target = readAccessRequestTarget(row)
    if (isWorkspaceMembershipTarget(target) && !isFulfilledSnapshot(row))
      return loadMembershipPreview(executor, row, target, actor)
    return (await loadReviewPreview(row, prepared)).preview
  },
})

/** Refuses an apply against a preview the request has moved past. */
function assertCurrentPreview(preview: AccessRequestPreview, expectedFingerprint: string) {
  if (!preview.canApply)
    throw new OrchestrationError(
      'conflict',
      preview.unavailableReason ?? 'This request can no longer be fulfilled'
    )
  if (preview.fingerprint !== expectedFingerprint)
    throw new OrchestrationError(
      'conflict',
      'The policy or affected scope changed. Review the updated preview before applying.'
    )
}

async function decideAccessRequest(
  executor: DbTransaction,
  requestId: string,
  decision: Parameters<typeof decideAccessRequestsTx>[2],
  now: Date
): Promise<StoredAccessRequest> {
  const [updated] = await decideAccessRequestsTx(
    executor,
    eq(permissionAccessRequest.id, requestId),
    decision,
    now
  )
  return updated
}

interface ResolveOutcome {
  request: AccessRequestRecord
  changed: boolean
  decision?: AccessRequestDecision
  /** Workspace access the commit changed, whose credential memberships follow it after commit. */
  reconcile?: { workspaceId: string; actorUserId: string | null }
}

export const resolveAccessRequest = defineAuthorizedAccessRequestAdministrationUseCase({
  operation: accessRequestOperations.resolve,
  scope: (input: ResolveInput) => organizationScope(input),
  mutation: true,
  prepare: async ({ input }) => {
    if (input.decision.action === 'decline') return null
    const row = await loadStoredAccessRequest(db, input.organizationId, input.requestId)
    if (row.status !== 'pending') return null
    return preparePolicyReview(row)
  },
  /**
   * Applying a membership request writes workspace access, whose locks rank ahead of the
   * organization mutation lock. A request's target and workspace never change, so the row is
   * read unlocked to choose them.
   */
  async lock({ input, executor }) {
    if (input.decision.action !== 'apply') return undefined
    const row = await loadStoredAccessRequest(executor, input.organizationId, input.requestId)
    const target = storedAccessRequestTargetSchema.safeParse(row.target)
    if (row.status !== 'pending' || !target.success || !isWorkspaceMembershipTarget(target.data))
      return undefined
    return lockMembershipRequest(executor, row, target.data)
  },
  retryTransaction: (error) =>
    error instanceof WorkspaceMembershipInvitationsChangedError ||
    isRetryableTransactionError(error),
  async execute({
    input,
    actor,
    principal,
    request,
    executor,
    prepared,
    locked,
  }): Promise<ResolveOutcome> {
    const actorUserId = actingUserId(actor)
    const row = await loadStoredAccessRequest(executor, input.organizationId, input.requestId, true)
    if (row.status !== 'pending')
      return { request: await presentAccessRequest(executor, row), changed: false }
    const target = readAccessRequestTarget(row)
    if (isWorkspaceMembershipTarget(target)) assertNotPartyToRequest(row, actor)
    const now = new Date()
    if (input.decision.action === 'decline') {
      /** An expired request lapsed on its own: it closes as expired, and nobody declined it. */
      const updated = await decideAccessRequest(
        executor,
        row.id,
        isAccessRequestExpired(row, now)
          ? { status: 'closed', decisionReason: WORKSPACE_MEMBERSHIP_REQUEST_EXPIRED_REASON }
          : { status: 'declined', decisionReason: input.decision.reason, decidedBy: actorUserId },
        now
      )
      return { request: await presentAccessRequest(executor, updated), changed: true }
    }
    if (isWorkspaceMembershipTarget(target)) {
      if (!locked)
        throw new OrchestrationError('conflict', 'This request changed. Review it again.')
      if (input.decision.newLimitCredits !== undefined)
        throw new OrchestrationError(
          'validation',
          'A credit limit cannot be applied to a workspace membership request'
        )
      const preview = await loadMembershipPreview(executor, row, target, actor)
      assertCurrentPreview(preview, input.decision.expectedFingerprint)
      const { appliedPermission, result } = await applyMembershipRequest(
        executor,
        row,
        preview,
        locked,
        input.decision.permission,
        { actor, principal, request }
      )
      const decision = storedAccessRequestDecisionSchema.parse({
        resolutionKind: preview.resolutionKind,
        changes: [],
        impact: preview.impact,
        group: null,
        currentLimitCredits: null,
        newLimitCredits: null,
        fingerprint: preview.fingerprint,
        membership: { ...preview.membership, appliedPermission },
      })
      const updated = await decideAccessRequest(
        executor,
        row.id,
        { status: 'fulfilled', decidedBy: actorUserId, decision },
        now
      )
      return {
        request: await presentAccessRequest(executor, updated),
        changed: true,
        decision,
        ...(result.outcome === 'unchanged'
          ? {}
          : { reconcile: { workspaceId: locked.locks.workspaceId, actorUserId } }),
      }
    }
    if (input.decision.permission !== undefined)
      throw new OrchestrationError(
        'validation',
        'A workspace permission applies only to a workspace membership request'
      )
    if (!prepared)
      throw new OrchestrationError('internal', 'Request preview preparation is missing')
    const { preview, policy } = await loadReviewPreview(row, prepared, executor)
    assertCurrentPreview(preview, input.decision.expectedFingerprint)
    if (!policy) throw new OrchestrationError('conflict', 'This request has already been fulfilled')
    const newLimitCredits = input.decision.newLimitCredits
    if (preview.resolutionKind === 'usage_limit') {
      if (
        newLimitCredits === undefined ||
        !Number.isSafeInteger(newLimitCredits) ||
        newLimitCredits <= (preview.currentLimitCredits ?? 0)
      )
        throw new OrchestrationError(
          'validation',
          'Enter a whole-number credit limit greater than the current limit'
        )
      await setOrgMemberUsageLimit(
        row.organizationId,
        row.requesterId,
        creditsToDollars(newLimitCredits),
        actorUserId ?? undefined,
        executor
      )
    } else {
      if (newLimitCredits !== undefined)
        throw new OrchestrationError(
          'validation',
          'A credit limit cannot be applied to a permission request'
        )
      if (!policy.group || !policy.delta)
        throw new OrchestrationError(
          'conflict',
          'The governing permission group is no longer available'
        )
      if (policy.delta.changes.length)
        await executor
          .update(permissionGroup)
          .set({ config: policy.delta.config, updatedAt: now })
          .where(
            and(
              eq(permissionGroup.id, policy.group.permissionGroupId),
              eq(permissionGroup.organizationId, row.organizationId)
            )
          )
    }
    const decision = storedAccessRequestDecisionSchema.parse({
      resolutionKind: preview.resolutionKind,
      changes: preview.changes,
      impact: preview.impact,
      group: preview.group,
      currentLimitCredits: preview.currentLimitCredits,
      newLimitCredits: newLimitCredits ?? null,
      fingerprint: preview.fingerprint,
    })
    const updated = await decideAccessRequest(
      executor,
      row.id,
      { status: 'fulfilled', decidedBy: actorUserId, decision },
      now
    )
    return { request: await presentAccessRequest(executor, updated), changed: true, decision }
  },
  async afterCommit({ result }) {
    if (result.reconcile)
      await reconcileWorkspacePermissionCredentials(
        result.reconcile.workspaceId,
        result.reconcile.actorUserId
      )
  },
  projectAudit: ({ result }) => {
    if (!result.changed) return []
    const { decision } = result
    const entries: WorkspaceUseCaseAuditEntry[] = [
      {
        action:
          result.request.status === 'fulfilled'
            ? AuditAction.PERMISSION_ACCESS_REQUEST_FULFILLED
            : result.request.status === 'closed'
              ? AuditAction.PERMISSION_ACCESS_REQUEST_CLOSED
              : AuditAction.PERMISSION_ACCESS_REQUEST_DECLINED,
        resourceType: AuditResourceType.PERMISSION_ACCESS_REQUEST,
        resourceId: result.request.id,
        workspaceId: result.request.workspaceId,
        metadata: {
          target: result.request.target,
          requesterId: result.request.requester.id,
          filedBy: result.request.filedBy,
          externalRef: result.request.context?.externalRef ?? null,
          ...(decision ? { decision } : {}),
        },
      },
    ]
    if (decision?.resolutionKind === 'permission' && decision.group && decision.changes.length) {
      entries.push({
        action: AuditAction.PERMISSION_GROUP_UPDATED,
        resourceType: AuditResourceType.PERMISSION_GROUP,
        resourceId: decision.group.id,
        resourceName: decision.group.name,
        metadata: { requestId: result.request.id, changes: decision.changes },
      })
    }
    if (decision?.resolutionKind === 'usage_limit') {
      entries.push({
        action: AuditAction.ORG_MEMBER_USAGE_LIMIT_CHANGED,
        resourceType: AuditResourceType.ORGANIZATION,
        resourceId: result.request.organizationId,
        metadata: {
          requestId: result.request.id,
          userId: result.request.requester.id,
          creditLimit: decision.newLimitCredits,
          previousCreditLimit: decision.currentLimitCredits,
        },
      })
    }
    return entries
  },
})
