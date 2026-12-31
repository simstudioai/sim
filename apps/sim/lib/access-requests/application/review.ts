import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { createLogger } from '@sim/logger'
import { defineAuthorizedAccessRequestAdministrationUseCase } from '@/lib/access-requests/application/authorized-use-case'
import { accessRequestKindFor } from '@/lib/access-requests/application/kinds'
import type {
  AccessRequestApplyDecision,
  AccessRequestApplyField,
  AccessRequestKindResolver,
} from '@/lib/access-requests/application/kinds/types'
import { accessRequestOperations } from '@/lib/access-requests/application/operations'
import { prepareAccessRequestPolicy } from '@/lib/access-requests/application/prepare'
import { resolveActor } from '@/lib/access-requests/application/principal'
import { ACCESS_REQUEST_EXPIRED_REASON } from '@/lib/access-requests/constants'
import {
  type AccessRequestOutcome,
  decideAccessRequest,
  isAccessRequestExpired,
} from '@/lib/access-requests/filing'
import {
  loadPendingEntry,
  loadStoredAccessRequest,
  presentAccessRequest,
  readAccessRequestTarget,
  type StoredAccessRequest,
} from '@/lib/access-requests/repository'
import { isWorkspaceOnlyTarget } from '@/lib/access-requests/requested-for'
import {
  type AccessRequestApplyOutcome,
  type AccessRequestDecision,
  type AccessRequestGrantPlace,
  storedAccessRequestDecisionSchema,
  storedAccessRequestTargetSchema,
} from '@/lib/access-requests/schemas'
import type { AccessRequestScope } from '@/lib/access-requests/targets'
import type {
  AccessRequestOutcomeChoice,
  AccessRequestPreview,
  AccessRequestRecord,
  ResolveAccessRequestDecision,
} from '@/lib/access-requests/types'
import type { WorkspaceUseCaseAuditEntry } from '@/lib/core/application/authorized-workspace-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { reconcileWorkspacePermissionCredentials } from '@/lib/workspaces/permissions/management-store'

const logger = createLogger('AccessRequestReview')

interface ReviewInput {
  organizationId: string
  requestId: string
}
interface PreviewInput extends ReviewInput {
  /** For a permission request: preview giving a person or the workspace a grant, or changing the group. */
  outcome?: AccessRequestApplyOutcome
  /** For a `grant` outcome: where it would apply; as the request asked when not given. */
  appliesIn?: AccessRequestGrantPlace
}
interface ResolveInput extends ReviewInput {
  decision: ResolveAccessRequestDecision
}

/** What a preview or an apply chose for a permission request; `policy` unless it says otherwise. */
function outcomeChoice(input: {
  outcome?: AccessRequestApplyOutcome
  appliesIn?: AccessRequestGrantPlace
}): AccessRequestOutcomeChoice {
  return { outcome: input.outcome ?? 'policy', appliesIn: input.appliesIn }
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
  const request = await presentAccessRequest(executor, row, true)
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
  appliesIn: 'Where access applies',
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

interface DecidedAccessRequest {
  request: AccessRequestRecord
  decision?: AccessRequestDecision
}

interface ResolveOutcome {
  request: AccessRequestRecord
  /**
   * What a reviewer reads back: `request`, or, when its person no longer qualified and it closed,
   * one the same approval fulfilled for someone who joined it.
   */
  reviewed: AccessRequestRecord
  changed: boolean
  /** Every request the decision ended: the reviewed one, and any that shared its entry. */
  decided: DecidedAccessRequest[]
  /** Workspace access the commit changed, whose credential memberships follow it after commit. */
  reconcile?: { workspaceId: string; actorUserId: string | null }
}

/**
 * Whether a request is for an item only a workspace can use, for which one stored before requests
 * could name a workspace belongs to the workspace's entry too.
 */
async function isWorkspaceOnlyRequest(row: StoredAccessRequest): Promise<boolean> {
  const target = readAccessRequestTarget(row)
  if (!row.workspaceId || (target.kind !== 'integration' && target.kind !== 'feature')) return false
  const { catalog } = await prepareAccessRequestPolicy(row, row.requesterId, target.kind)
  return isWorkspaceOnlyTarget(target, catalog)
}

export const resolveAccessRequest = defineAuthorizedAccessRequestAdministrationUseCase({
  operation: accessRequestOperations.resolve,
  scope: (input: ResolveInput) => organizationScope(input),
  mutation: true,
  prepare: async ({ input }) => {
    const row = await loadStoredAccessRequest(db, input.organizationId, input.requestId)
    if (row.status !== 'pending') return null
    return input.decision.action === 'decline'
      ? { declinesWorkspaceOnly: await isWorkspaceOnlyRequest(row) }
      : { review: await prepareReview(row) }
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
    if (row.status !== 'pending') {
      const request = await presentAccessRequest(executor, row, true)
      return { request, reviewed: request, changed: false, decided: [] }
    }
    const target = readAccessRequestTarget(row)
    const kind = accessRequestKindFor(target)
    kind.assertMayResolve?.(row, actor)
    const now = new Date()
    /** Ends each request, then reads the reviewed one back with everyone decided with it. */
    const decide = async (
      outcomes: readonly { requestId: string; outcome: AccessRequestOutcome }[]
    ): Promise<ResolveOutcome> => {
      const decided: DecidedAccessRequest[] = []
      let addressed = row
      let fulfilled: StoredAccessRequest | undefined
      for (const { requestId, outcome } of outcomes) {
        const updated = await decideAccessRequest(executor, requestId, outcome, now)
        if (requestId === row.id) addressed = updated
        if (updated.status === 'fulfilled') fulfilled ??= updated
        decided.push({
          request: await presentAccessRequest(executor, updated),
          decision: outcome.decision,
        })
      }
      const request = await presentAccessRequest(executor, addressed, true)
      return {
        request,
        reviewed:
          addressed.status === 'closed' && fulfilled
            ? await presentAccessRequest(executor, fulfilled, true)
            : request,
        changed: true,
        decided,
      }
    }
    if (input.decision.action === 'decline') {
      const { reason } = input.decision
      const { organizationId, workspaceId, targetKey } = row
      const workspaceOnly = prepared?.declinesWorkspaceOnly ?? false
      /** Declining one request for a workspace declines everyone's. */
      const entry =
        workspaceId && (workspaceOnly || row.requestedFor === 'workspace')
          ? await loadPendingEntry(
              executor,
              { organizationId, workspaceId, targetKey },
              workspaceOnly,
              true
            )
          : [row]
      /** An expired request lapsed on its own: it closes as expired, and nobody declined it. */
      return decide(
        entry.map((request) => ({
          requestId: request.id,
          outcome: isAccessRequestExpired(request, now)
            ? { status: 'closed', decisionReason: ACCESS_REQUEST_EXPIRED_REASON }
            : { status: 'declined', decisionReason: reason, decider: actor },
        }))
      )
    }
    refuseOtherKindsApplyFields(kind, input.decision)
    const review = await kind.review({
      executor,
      row,
      target,
      actor,
      prepared: prepared?.review ?? null,
      choice: outcomeChoice(input.decision),
      lockingTx: executor,
      locked,
    })
    assertCurrentPreview(review.preview, input.decision.expectedFingerprint)
    const applied = await review.apply({
      executor,
      row,
      decision: input.decision,
      source: { actor, principal, request },
      now,
    })
    const { note } = input.decision
    const entry =
      'entry' in applied ? applied.entry : [{ requestId: row.id, decision: applied.decision }]
    return {
      ...(await decide(
        entry.map(({ requestId, decision }) => ({
          requestId,
          outcome: decision
            ? { status: 'fulfilled', decider: actor, decision, decisionReason: note }
            : {
                status: 'closed',
                decisionReason:
                  'Membership or the governing policy changed after this request was created.',
              },
        }))
      )),
      reconcile: applied.reconcile,
    }
  },
  async afterCommit({ result }) {
    if (result.reconcile)
      await reconcileWorkspacePermissionCredentials(
        result.reconcile.workspaceId,
        result.reconcile.actorUserId
      )
  },
  projectAudit: ({ result }) =>
    result.decided.flatMap(({ request, decision }, index): WorkspaceUseCaseAuditEntry[] => {
      /** A person's grant is their own; a workspace grant or group change is made once for all. */
      const recordsChange = decision && (index === 0 || decision.outcome === 'grant')
      return [
        {
          action:
            request.status === 'fulfilled'
              ? AuditAction.PERMISSION_ACCESS_REQUEST_FULFILLED
              : request.status === 'closed'
                ? AuditAction.PERMISSION_ACCESS_REQUEST_CLOSED
                : AuditAction.PERMISSION_ACCESS_REQUEST_DECLINED,
          resourceType: AuditResourceType.PERMISSION_ACCESS_REQUEST,
          resourceId: request.id,
          workspaceId: request.workspaceId,
          metadata: {
            target: request.target,
            requesterId: request.requester.id,
            requestedFor: request.requestedFor,
            filedBy: request.filedBy,
            externalRef: request.context?.externalRef ?? null,
            ...(decision ? { decision } : {}),
          },
        },
        ...(recordsChange
          ? (accessRequestKindFor(request.target).projectAudit?.(decision, request) ?? [])
          : []),
      ]
    }),
})
