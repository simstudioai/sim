import { isRecordLike, toRecord } from '@sim/utils/object'
import type { PausePointAutomaticResume } from '@/lib/api/contracts/workflows'
import {
  assertBillingAttributionSnapshot,
  type BillingAttributionSnapshot,
} from '@/lib/billing/core/attribution'
import {
  AUTOMATIC_RESUME_INTERVENTION_PREFIX,
  type AutomaticResumeWaitingMetadata,
  isAutomaticResumeFailureKind,
  readableResumeReason,
} from '@/lib/workflows/executor/resume-policy'
import type { PausePoint } from '@/executor/types'

export interface PausedExecutionResumeMetadata {
  executorUserId: string
  workspaceId: string
  billingAttribution: BillingAttributionSnapshot
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function createPausedExecutionResumeMetadata(
  snapshotValue: unknown,
  executorUserId?: string
): PausedExecutionResumeMetadata {
  if (!isRecordLike(snapshotValue) || !isRecordLike(snapshotValue.metadata)) {
    throw new Error('Paused execution snapshot metadata is missing')
  }

  const snapshotMetadata = snapshotValue.metadata
  if (!isNonEmptyString(snapshotMetadata.workspaceId)) {
    throw new Error('Paused execution snapshot workspace ID is missing')
  }

  const billingAttribution = assertBillingAttributionSnapshot(snapshotMetadata.billingAttribution)
  if (billingAttribution.workspaceId !== snapshotMetadata.workspaceId) {
    throw new Error('Paused execution workspace does not match its billing attribution')
  }

  const resolvedExecutorUserId = isNonEmptyString(executorUserId)
    ? executorUserId
    : isNonEmptyString(snapshotMetadata.userId)
      ? snapshotMetadata.userId
      : billingAttribution.actorUserId

  return {
    executorUserId: resolvedExecutorUserId,
    workspaceId: snapshotMetadata.workspaceId,
    billingAttribution,
  }
}

export function parsePausedExecutionResumeMetadata(
  value: unknown
): PausedExecutionResumeMetadata | null {
  if (!isRecordLike(value) || !isNonEmptyString(value.executorUserId)) {
    return null
  }
  if (!isNonEmptyString(value.workspaceId)) {
    return null
  }

  try {
    const billingAttribution = assertBillingAttributionSnapshot(value.billingAttribution)
    if (billingAttribution.workspaceId !== value.workspaceId) {
      return null
    }
    return {
      executorUserId: value.executorUserId,
      workspaceId: value.workspaceId,
      billingAttribution,
    }
  } catch {
    return null
  }
}

/** The waiting state as a reader may see it: its `reason` follows `readableResumeReason`. */
export function getAutomaticResumeWaitingMetadata(
  value: unknown
): AutomaticResumeWaitingMetadata | null {
  if (!isRecordLike(value) || !isRecordLike(value.automaticResumeWaiting)) {
    return null
  }

  const waiting = value.automaticResumeWaiting
  if (
    !isNonEmptyString(waiting.contextId) ||
    !isNonEmptyString(waiting.reason) ||
    !isNonEmptyString(waiting.recordedAt)
  ) {
    return null
  }
  const reason = readableResumeReason(waiting.reason, waiting.message)
  if (!reason) return null

  return {
    contextId: waiting.contextId,
    reason,
    recordedAt: waiting.recordedAt,
    state: waiting.state === 'intervention_required' ? 'intervention_required' : 'waiting',
    retryCount:
      typeof waiting.retryCount === 'number' &&
      Number.isInteger(waiting.retryCount) &&
      waiting.retryCount >= 0
        ? waiting.retryCount
        : 0,
  }
}

/**
 * Where a pause point's automatic resume stands, from its reason as {@link readableResumeReason}
 * returns it: a reason Sim gave up on starts with {@link AUTOMATIC_RESUME_INTERVENTION_PREFIX},
 * which is dropped here. The refusal's kind is recorded once per run, so it is known only for the
 * pause the run's waiting state names, and only for a timed wait: a human pause records how its
 * resume is retried, which can differ from why it was refused.
 */
export function getPausePointAutomaticResume(
  point: Pick<PausePoint, 'contextId' | 'pauseKind' | 'automaticResumeWaitingReason'>,
  metadata: unknown
): PausePointAutomaticResume | null {
  const reason = point.automaticResumeWaitingReason
  if (!reason) return null
  const stopped = reason.startsWith(AUTOMATIC_RESUME_INTERVENTION_PREFIX)
  const failure = toRecord(metadata).automaticResumeFailure
  return {
    state: stopped ? 'intervention_required' : 'waiting',
    reason: stopped ? reason.slice(AUTOMATIC_RESUME_INTERVENTION_PREFIX.length) : reason,
    failure:
      point.pauseKind === 'time' &&
      getAutomaticResumeWaitingMetadata(metadata)?.contextId === point.contextId &&
      isAutomaticResumeFailureKind(failure)
        ? failure
        : null,
  }
}

/** A paused execution's metadata as a reader may see it. */
export function readablePausedExecutionMetadata(value: unknown): Record<string, unknown> {
  return {
    ...toRecord(value),
    automaticResumeWaiting: getAutomaticResumeWaitingMetadata(value) ?? undefined,
  }
}
