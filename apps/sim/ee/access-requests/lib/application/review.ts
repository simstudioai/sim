import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { createLogger } from '@sim/logger'
import type { WorkspaceUseCaseAuditEntry } from '@/lib/core/application/authorized-workspace-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { reconcileWorkspacePermissionCredentials } from '@/lib/workspaces/permissions/management-store'
import { defineAuthorizedAccessRequestAdministrationUseCase } from '@/ee/access-requests/lib/application/authorized-use-case'
import { accessRequestKindFor } from '@/ee/access-requests/lib/application/kinds'
import type {
  AccessRequestApplyDecision,
  AccessRequestApplyField,
  AccessRequestKindResolver,
} from '@/ee/access-requests/lib/application/kinds/types'
import { accessRequestOperations } from '@/ee/access-requests/lib/application/operations'
import { resolveActor } from '@/ee/access-requests/lib/application/principal'
import { ACCESS_REQUEST_EXPIRED_REASON } from '@/ee/access-requests/lib/constants'
import { decideAccessRequest, isAccessRequestExpired } from '@/ee/access-requests/lib/filing'
import {
  loadStoredAccessRequest,
  presentAccessRequest,
  readAccessRequestTarget,
  type StoredAccessRequest,
} from '@/ee/access-requests/lib/repository'
import {
  type AccessRequestApplyOutcome,
  type AccessRequestDecision,
  storedAccessRequestDecisionSchema,
  storedAccessRequestTargetSchema,
} from '@/ee/access-requests/lib/schemas'
import type { AccessRequestScope } from '@/ee/access-requests/lib/targets'
import type {
  AccessRequestOutcomeChoice,
  AccessRequestPreview,
  AccessRequestRecord,
  ResolveAccessRequestDecision,
} from '@/ee/access-requests/lib/types'

const logger = createLogger('AccessRequestReview')

interface ReviewInput {
  organizationId: string
  requestId: string
}
interface PreviewInput extends ReviewInput {
  /** For a permission request: preview giving the requester a grant, or changing the group. */
  outcome?: AccessRequestApplyOutcome
  /** For a `grant` outcome: the existing grant to add the requester to. */
  grantId?: string
}
interface ResolveInput extends ReviewInput {
  decision: ResolveAccessRequestDecision
}

/** What a preview or an apply chose for a permission request; `policy` unless it says otherwise. */
function outcomeChoice(input: {
  outcome?: AccessRequestApplyOutcome
  grantId?: string
}): AccessRequestOutcomeChoice {
  return { outcome: input.outcome ?? 'policy', grantId: input.grantId ?? null }
}
const organizationScope = (input: ReviewInput): AccessRequestScope => ({
  kind: 'organization',
  organizationId: input.organizationId,
})

function isFulfilledSnapshot(row: StoredAccessRequest): boolean {
  return row.status === 'fulfilled' && Boolean(row.decision)
}

/** A fulfilled request's preview, from the decision it stored when it was applied. */
async function presentFulfilledPreview(
  executor: DbOrTx,
  row: StoredAccessRequest,
  kind: AccessRequestKindResolver
): Promise<AccessRequestPreview> {
  const request = await presentAccessRequest(executor, row)
  const parsed = storedAccessRequestDecisionSchema.safeParse(row.decision)
  if (!parsed.success) {
    logger.warn('Refused an access request with an unreadable decision', { requestId: row.id })
    throw new OrchestrationError('not_found', 'Access request not found')
  }
  const decision = parsed.data
  return kind.presentFulfilled(decision, {
    request,
    changes: decision.changes,
    impact: decision.impact,
    fingerprint: decision.fingerprint,
    canApply: false,
    unavailableReason: 'This request has already been fulfilled.',
    newLimitCredits: decision.newLimitCredits,
  })
}

/** What a kind reads before any transaction opens; a fulfilled request reads its snapshot. */
function prepareReview(row: StoredAccessRequest) {
  if (isFulfilledSnapshot(row)) return null
  const target = readAccessRequestTarget(row)
  return accessRequestKindFor(target).prepare(row, target)
}

export const previewAccessRequest = defineAuthorizedAccessRequestAdministrationUseCase({
  operation: accessRequestOperations.preview,
  scope: (input: PreviewInput) => organizationScope(input),
  prepare: async ({ input }) =>
    prepareReview(await loadStoredAccessRequest(db, input.organizationId, input.requestId)),
  async execute({ input, actor, executor, prepared }) {
    const row = await loadStoredAccessRequest(executor, input.organizationId, input.requestId)
    const target = readAccessRequestTarget(row)
    const kind = accessRequestKindFor(target)
    if (isFulfilledSnapshot(row)) return presentFulfilledPreview(executor, row, kind)
    return (
      await kind.review({ executor, row, target, actor, prepared, choice: outcomeChoice(input) })
    ).preview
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

/** What each apply field sets, for refusing it on a kind that does not take it. */
const APPLY_FIELD_NAMES: Record<AccessRequestApplyField, string> = {
  newLimitCredits: 'A credit limit',
  permission: 'A workspace permission',
  newWorkspaceLimitCredits: 'A workspace credit budget',
  outcome: 'An outcome',
  grantId: 'A grant',
  endsAt: 'An end date',
}

/** Refuses a field another kind takes, so a client hears so instead of having it ignored. */
function refuseOtherKindsApplyFields(
  kind: AccessRequestKindResolver,
  decision: AccessRequestApplyDecision
) {
  for (const field of Object.keys(APPLY_FIELD_NAMES) as AccessRequestApplyField[]) {
    if (!kind.applyFields.includes(field) && decision[field] !== undefined)
      throw new OrchestrationError(
        'validation',
        `${APPLY_FIELD_NAMES[field]} cannot be applied to a ${kind.label} request`
      )
  }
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
    return prepareReview(row)
  },
  /**
   * A kind's apply may need locks the platform ranks ahead of the organization mutation lock,
   * such as a membership request's workspace access locks, and rows it must hold before the
   * workspace row, such as the approver's and requester's memberships, which the kind locks after
   * taking the organization mutation lock itself. A request's target and workspace never change,
   * so the row is read unlocked to choose them.
   */
  async lock({ input, executor, principal }) {
    if (input.decision.action !== 'apply') return undefined
    const row = await loadStoredAccessRequest(executor, input.organizationId, input.requestId)
    const target = storedAccessRequestTargetSchema.safeParse(row.target)
    if (row.status !== 'pending' || !target.success) return undefined
    return accessRequestKindFor(target.data).lock?.(
      executor,
      row,
      target.data,
      resolveActor(principal)
    )
  },
  async execute({
    input,
    actor,
    principal,
    request,
    executor,
    prepared,
    locked,
  }): Promise<ResolveOutcome> {
    const row = await loadStoredAccessRequest(executor, input.organizationId, input.requestId, true)
    if (row.status !== 'pending')
      return { request: await presentAccessRequest(executor, row), changed: false }
    const target = readAccessRequestTarget(row)
    const kind = accessRequestKindFor(target)
    kind.assertMayResolve?.(row, actor)
    const now = new Date()
    if (input.decision.action === 'decline') {
      /** An expired request lapsed on its own: it closes as expired, and nobody declined it. */
      const updated = await decideAccessRequest(
        executor,
        row.id,
        isAccessRequestExpired(row, now)
          ? { status: 'closed', decisionReason: ACCESS_REQUEST_EXPIRED_REASON }
          : { status: 'declined', decisionReason: input.decision.reason, decider: actor },
        now
      )
      return { request: await presentAccessRequest(executor, updated), changed: true }
    }
    refuseOtherKindsApplyFields(kind, input.decision)
    const review = await kind.review({
      executor,
      row,
      target,
      actor,
      prepared,
      choice: outcomeChoice(input.decision),
      now,
      lockingTx: executor,
      locked,
    })
    assertCurrentPreview(review.preview, input.decision.expectedFingerprint)
    const { decision, reconcile } = await review.apply({
      executor,
      row,
      decision: input.decision,
      source: { actor, principal, request },
      now,
    })
    const updated = await decideAccessRequest(
      executor,
      row.id,
      { status: 'fulfilled', decider: actor, decision },
      now
    )
    return {
      request: await presentAccessRequest(executor, updated),
      changed: true,
      decision,
      reconcile,
    }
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
    const kindAudit = decision
      ? accessRequestKindFor(result.request.target).projectAudit?.(decision, result.request)
      : undefined
    return kindAudit ? [...entries, ...kindAudit] : entries
  },
})
