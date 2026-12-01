import { resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { isRecordLike } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import type { ExecutionMetadata } from '@/executor/execution/types'
import type { ExecutionResumer } from '@/executor/types'

export const RESUME_ADMISSION_RETRY_DELAY_MS = 60_000
export const AUTOMATIC_RESUME_WAITING_REASON_MAX_LENGTH = 500
export const MAX_AUTOMATIC_RESUME_ADMISSION_RETRIES = 3

const TRUNCATION_SUFFIX = '...'
const DEFAULT_WAITING_REASON = 'Resume admission is temporarily unavailable'

export interface AutomaticResumeWaitingMetadata {
  contextId: string
  reason: string
  recordedAt: string
  state: 'waiting' | 'intervention_required'
  retryCount: number
}

export type AutomaticResumeAdmissionFailureDecision =
  | {
      state: 'waiting'
      retryCount: number
      retryAt: Date
    }
  | {
      state: 'intervention_required'
      retryCount: number
      retryAt: null
    }

export function getResumeAdmissionRetryAt(now: Date): Date {
  return new Date(now.getTime() + RESUME_ADMISSION_RETRY_DELAY_MS)
}

export function resolveAutomaticResumeAdmissionFailure(args: {
  currentRetryCount: number
  retryable: boolean
  now: Date
  retryAt?: Date
}): AutomaticResumeAdmissionFailureDecision {
  const currentRetryCount = Math.max(0, Math.floor(args.currentRetryCount))
  if (!args.retryable) {
    return {
      state: 'intervention_required',
      retryCount: currentRetryCount,
      retryAt: null,
    }
  }

  if (currentRetryCount >= MAX_AUTOMATIC_RESUME_ADMISSION_RETRIES) {
    return {
      state: 'intervention_required',
      retryCount: MAX_AUTOMATIC_RESUME_ADMISSION_RETRIES,
      retryAt: null,
    }
  }

  return {
    state: 'waiting',
    retryCount: currentRetryCount + 1,
    retryAt: args.retryAt ?? getResumeAdmissionRetryAt(args.now),
  }
}

export function normalizeAutomaticResumeWaitingReason(reason: string): string {
  const normalized = reason.trim() || DEFAULT_WAITING_REASON
  return truncate(
    normalized,
    AUTOMATIC_RESUME_WAITING_REASON_MAX_LENGTH - TRUNCATION_SUFFIX.length,
    TRUNCATION_SUFFIX
  )
}

/**
 * Who a resume attempt runs as for operations that act as the run's person. Once someone other
 * than that person resumed the run, their input is in its state, so that resumer stays for every
 * later segment: whether a segment that paused again recorded it in the snapshot, or it sits on a
 * point whose branch completed without pausing. Otherwise the point's own resumer applies, and a
 * timer resume, which records none, keeps the earlier one.
 */
export function resumerOf(
  base: Pick<ExecutionMetadata, 'principal' | 'resumedBy'>,
  current: unknown,
  completedPoints: Iterable<{ resumedBy?: unknown }>
): { resumedBy?: ExecutionResumer } {
  const person = resolvePrincipalSubjectUserId(base.principal) ?? null
  const earlier = [base.resumedBy, ...Array.from(completedPoints, (point) => point.resumedBy)]
  const foreign = earlier.find(
    (resumer): resumer is ExecutionResumer =>
      isExecutionResumer(resumer) && resumer.subjectUserId !== person
  )
  const resumedBy = foreign ?? (isExecutionResumer(current) ? current : base.resumedBy)
  return resumedBy ? { resumedBy } : {}
}

function isExecutionResumer(value: unknown): value is ExecutionResumer {
  return (
    isRecordLike(value) && (value.subjectUserId === null || typeof value.subjectUserId === 'string')
  )
}
