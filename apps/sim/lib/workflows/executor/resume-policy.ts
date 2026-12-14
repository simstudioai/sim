import { resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { isRecordLike } from '@sim/utils/object'
import { backoffWithJitter } from '@sim/utils/retry'
import { truncate } from '@sim/utils/string'
import { ADMISSION_REJECTION_CODE } from '@/lib/core/admission/rejection'
import {
  type AdmissionFailureLike,
  isReservationHeadroomDenial,
} from '@/lib/core/admission/transient-failure'
import type { ExecutionMetadata } from '@/executor/execution/types'
import type { ExecutionResumer } from '@/executor/types'

/** The first retry waits about a minute and each later one doubles, up to an hour. */
const RESUME_ADMISSION_RETRY_BASE_MS = 60_000
const RESUME_ADMISSION_RETRY_MAX_MS = 60 * 60_000
/** About three days of retries: a few short ones, then hourly. */
export const MAX_TRANSIENT_RESUME_ADMISSION_RETRIES = 80
/** About 40 days of hourly retries: longer than a billing period, so the usage limit resets within it. */
export const MAX_USAGE_LIMITED_RESUME_ADMISSION_RETRIES = 1000
export const AUTOMATIC_RESUME_WAITING_REASON_MAX_LENGTH = 500

const TRUNCATION_SUFFIX = '...'
const DEFAULT_WAITING_REASON = 'Resume admission is temporarily unavailable'

/**
 * Why an automatic resume was not admitted, which decides how long Sim keeps retrying it:
 * - `usage_limited`: the workspace is over its usage limit, which clears on upgrade or at the next
 *   billing period, so the wait keeps retrying long enough to outlast a period.
 * - `transient`: an outage or a full queue, retried for days.
 * - `permanent`: retrying reads the same answer, so a person must step in now.
 */
export type AutomaticResumeFailureKind = 'usage_limited' | 'transient' | 'permanent'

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

/** Classifies an admission refusal (a preprocessing error or a resume admission error). */
export function classifyAutomaticResumeFailure(
  failure: AdmissionFailureLike
): AutomaticResumeFailureKind {
  if (failure.retryable === true) return 'transient'
  if (
    failure.code === ADMISSION_REJECTION_CODE.USAGE_LIMIT_EXCEEDED ||
    isReservationHeadroomDenial(failure)
  ) {
    return 'usage_limited'
  }
  return 'permanent'
}

const MAX_RETRIES_BY_KIND: Record<AutomaticResumeFailureKind, number> = {
  usage_limited: MAX_USAGE_LIMITED_RESUME_ADMISSION_RETRIES,
  transient: MAX_TRANSIENT_RESUME_ADMISSION_RETRIES,
  permanent: 0,
}

/**
 * Decides what a refused automatic resume does next. The retry count belongs to one kind of
 * refusal: when the kind changes (a usage-limited wait hits an outage, or the reverse), the new
 * kind starts its own budget, so a blip never spends the budget of the refusal before it.
 */
export function resolveAutomaticResumeAdmissionFailure(args: {
  currentRetryCount: number
  failure: AutomaticResumeFailureKind
  /** The kind of the previous refusal, when one is recorded. */
  previousFailure?: string | null
  now: Date
}): AutomaticResumeAdmissionFailureDecision {
  const kindChanged = Boolean(args.previousFailure) && args.previousFailure !== args.failure
  const currentRetryCount = kindChanged ? 0 : Math.max(0, Math.floor(args.currentRetryCount))
  if (currentRetryCount >= MAX_RETRIES_BY_KIND[args.failure]) {
    return {
      state: 'intervention_required',
      retryCount: currentRetryCount,
      retryAt: null,
    }
  }

  const retryCount = currentRetryCount + 1
  const delayMs = backoffWithJitter(retryCount, null, {
    baseMs: RESUME_ADMISSION_RETRY_BASE_MS,
    maxMs: RESUME_ADMISSION_RETRY_MAX_MS,
  })
  return {
    state: 'waiting',
    retryCount,
    retryAt: new Date(args.now.getTime() + delayMs),
  }
}

/** Whether a pause's `resumeAt` is a valid time that has passed. */
export function isResumeDue(resumeAt: string | null | undefined, now: Date): boolean {
  if (!resumeAt) return false
  return new Date(resumeAt).getTime() <= now.getTime()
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
