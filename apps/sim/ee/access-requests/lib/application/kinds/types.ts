import type { WorkspaceUseCaseAuditEntry } from '@/lib/core/application/authorized-workspace-use-case'
import type { OrchestrationRequestContext } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import type { MembershipRequestLocks } from '@/ee/access-requests/lib/application/membership-review'
import type { AccessRequestPrincipal } from '@/ee/access-requests/lib/application/operations'
import type { PreparedAccessRequestPolicy } from '@/ee/access-requests/lib/application/prepare'
import type { AccessRequestActor } from '@/ee/access-requests/lib/application/principal'
import type { StoredAccessRequest } from '@/ee/access-requests/lib/repository'
import type { AccessRequestDecision } from '@/ee/access-requests/lib/schemas'
import type { StoredAccessRequestTarget } from '@/ee/access-requests/lib/targets'
import type {
  AccessRequestOutcomeChoice,
  AccessRequestPreview,
  AccessRequestRecord,
  ResolveAccessRequestDecision,
} from '@/ee/access-requests/lib/types'

export type AccessRequestApplyDecision = Extract<ResolveAccessRequestDecision, { action: 'apply' }>

/** The fields an apply may carry besides its fingerprint; each belongs to exactly one kind. */
export type AccessRequestApplyField = Exclude<
  keyof AccessRequestApplyDecision,
  'action' | 'expectedFingerprint'
>

/** What a kind reads before the resolve transaction opens, so none of it waits under locks. */
interface PreparedAccessRequestReview {
  policy?: PreparedAccessRequestPolicy
  /** Credits counted against a workspace's budget this budget month. */
  budgetCreditsUsed?: number
}

/** The locks a kind took ahead of the organization mutation lock, for its apply. */
type AccessRequestKindLocks = MembershipRequestLocks

/** Who resolves the request and how, for the audit records an apply writes itself. */
interface AccessRequestResolveSource {
  actor: AccessRequestActor
  principal: AccessRequestPrincipal
  request?: OrchestrationRequestContext
}

export interface AccessRequestKindReviewArgs {
  executor: DbOrTx
  row: StoredAccessRequest
  target: StoredAccessRequestTarget
  actor: AccessRequestActor
  prepared: PreparedAccessRequestReview | null
  /** What the reviewer chose for a permission request; `policy` when not given. */
  choice?: AccessRequestOutcomeChoice
  /** The resolve's time, so the review and the apply judge end dates alike. */
  now?: Date
  /**
   * Given in a resolve, the transaction the apply runs in: the review locks what the apply reads
   * and writes, so none of it changes between the fingerprint check and the write.
   */
  lockingTx?: DbTransaction
  locked?: AccessRequestKindLocks
}

interface AccessRequestKindApplyArgs {
  executor: DbTransaction
  row: StoredAccessRequest
  decision: AccessRequestApplyDecision
  source: AccessRequestResolveSource
  now: Date
}

interface AccessRequestKindApplied {
  decision: AccessRequestDecision
  /** Workspace access the commit changed, whose credential memberships follow it after commit. */
  reconcile?: { workspaceId: string; actorUserId: string | null }
}

/** A request as it stands, and how to apply exactly what was reviewed. */
interface AccessRequestKindReview {
  preview: AccessRequestPreview
  /** Validates the kind's apply field against the preview, then applies it. */
  apply(args: AccessRequestKindApplyArgs): Promise<AccessRequestKindApplied>
}

/**
 * How one kind of request is reviewed and applied. Review dispatches on the request's target and
 * refuses every apply field but the kind's own.
 */
export interface AccessRequestKindResolver {
  /** Names the kind in a refusal of another kind's apply field. */
  label: string
  /** The apply fields this kind takes. */
  applyFields: readonly AccessRequestApplyField[]
  prepare(
    row: StoredAccessRequest,
    target: StoredAccessRequestTarget
  ): Promise<PreparedAccessRequestReview>
  /**
   * Locks taken first in a resolve's apply, before the use case takes the organization mutation
   * lock: those the platform orders before that lock, and the rows a kind must hold before the
   * workspace row. Member rows rank after the organization mutation lock, so a kind that locks
   * them here takes that lock itself first, as `lockApproverAndRequester` does.
   */
  lock?(
    executor: DbTransaction,
    row: StoredAccessRequest,
    target: StoredAccessRequestTarget,
    actor: AccessRequestActor
  ): Promise<AccessRequestKindLocks | undefined>
  /** Refuses an actor who may not decide the request at all, declining included. */
  assertMayResolve?(row: StoredAccessRequest, actor: AccessRequestActor): void
  review(args: AccessRequestKindReviewArgs): Promise<AccessRequestKindReview>
  /** The preview of a fulfilled request, from what its decision stored. */
  presentFulfilled(
    decision: AccessRequestDecision,
    common: FulfilledPreviewCommon
  ): AccessRequestPreview
  /** Audit records of the change a fulfilled request applied, besides the request's own. */
  projectAudit?(
    decision: AccessRequestDecision,
    request: AccessRequestRecord
  ): WorkspaceUseCaseAuditEntry[]
}

interface FulfilledPreviewCommon {
  request: AccessRequestRecord
  changes: AccessRequestDecision['changes']
  impact: AccessRequestDecision['impact']
  fingerprint: string
  canApply: false
  unavailableReason: string
  newLimitCredits: number | null
}
