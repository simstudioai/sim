import { secondaryReservationConstraint } from '@/lib/billing/calculations/reservation-constraint'
import {
  reserveExecutionSlot,
  UsageReservationUnavailableError,
} from '@/lib/billing/calculations/usage-reservation'
import {
  type BillingAttributionSnapshot,
  resolveBillingAttribution,
} from '@/lib/billing/core/attribution'
import { checkExecutionUsageLimits } from '@/lib/billing/core/usage-gate-cache'
import {
  getReservationDenialDescriptor,
  type ReservationDenialReason,
} from '@/lib/core/admission/transient-failure'
import { isBillingEnabled, isHosted } from '@/lib/core/config/env-flags'

export interface WorkflowExecutionActorContext {
  userId: string
  billingAttribution?: BillingAttributionSnapshot
}

export async function resolveWorkflowExecutionBillingAttribution(
  context: WorkflowExecutionActorContext,
  targetWorkspaceId: string
): Promise<BillingAttributionSnapshot | undefined> {
  const rootAttribution = context.billingAttribution
  if (!rootAttribution) return undefined
  if (rootAttribution.workspaceId === targetWorkspaceId) return rootAttribution

  const childAttribution = await resolveBillingAttribution({
    actorUserId: context.userId,
    workspaceId: targetWorkspaceId,
  })
  if (
    childAttribution.actorUserId !== context.userId ||
    childAttribution.workspaceId !== targetWorkspaceId
  ) {
    throw new Error('Resolved workflow billing attribution does not match its actor and workspace')
  }
  return childAttribution
}

export interface WorkflowExecutionAdmission {
  billingAttribution: BillingAttributionSnapshot | undefined
  targetReservation: boolean
}

type ReservationDenialDescriptor = ReturnType<typeof getReservationDenialDescriptor>

export class WorkflowExecutionAdmissionError extends Error {
  readonly code: ReservationDenialDescriptor['code']
  readonly statusCode: ReservationDenialDescriptor['statusCode']
  readonly retryable: ReservationDenialDescriptor['retryable']

  constructor(message: string, descriptor: ReservationDenialDescriptor) {
    super(message)
    this.name = 'WorkflowExecutionAdmissionError'
    this.code = descriptor.code
    this.statusCode = descriptor.statusCode
    this.retryable = descriptor.retryable
  }
}

const TARGET_RESERVATION_DENIAL_MESSAGE = {
  payer_concurrency: 'Target workspace execution concurrency is currently exhausted',
  payer_headroom: 'Target workspace payer usage headroom is currently exhausted',
  member_headroom: 'Target workspace member usage headroom is currently exhausted',
  payer_limit_reached: 'Target workspace payer usage limit is reached',
  member_limit_reached: 'Target workspace member usage limit is reached',
  workspace_headroom: 'Target workspace credit budget headroom is currently exhausted',
  workspace_limit_reached: 'Target workspace credit budget is reached',
} as const satisfies Record<ReservationDenialReason, string>

export async function prepareWorkflowExecutionAdmission(
  context: WorkflowExecutionActorContext,
  targetWorkspaceId: string,
  childExecutionId: string
): Promise<WorkflowExecutionAdmission> {
  const billingAttribution = await resolveWorkflowExecutionBillingAttribution(
    context,
    targetWorkspaceId
  )
  const rootAttribution = context.billingAttribution
  const isCrossWorkspace =
    rootAttribution !== undefined && rootAttribution.workspaceId !== targetWorkspaceId

  if (!billingAttribution || !isCrossWorkspace) {
    return { billingAttribution, targetReservation: false }
  }

  const usage = await checkExecutionUsageLimits(billingAttribution)
  if (usage.isExceeded) {
    const descriptor = getReservationDenialDescriptor(
      usage.scope === 'member'
        ? 'member_headroom'
        : usage.scope === 'workspace'
          ? 'workspace_headroom'
          : 'payer_headroom'
    )
    throw new WorkflowExecutionAdmissionError(
      usage.message ?? 'Target workspace usage limit exceeded',
      descriptor
    )
  }
  if (isHosted && isBillingEnabled && !usage.payerUsage) {
    throw new UsageReservationUnavailableError(
      'Target workspace usage admission is temporarily unavailable. Please retry.'
    )
  }

  const payerUsage = usage.payerUsage ?? { currentUsage: 0, limit: 0 }
  const reservation = await reserveExecutionSlot({
    billingEntity: billingAttribution.billingEntity,
    executionId: childExecutionId,
    plan: billingAttribution.payerSubscription?.plan,
    enterpriseConcurrencyLimit: billingAttribution.payerSubscription?.enterpriseConcurrencyLimit,
    currentUsage: payerUsage.currentUsage,
    limit: payerUsage.limit,
    constraint: secondaryReservationConstraint(billingAttribution, usage),
  })
  if (!reservation.reserved) {
    const descriptor = getReservationDenialDescriptor(reservation.reason)
    throw new WorkflowExecutionAdmissionError(
      TARGET_RESERVATION_DENIAL_MESSAGE[reservation.reason],
      descriptor
    )
  }

  return { billingAttribution, targetReservation: true }
}
