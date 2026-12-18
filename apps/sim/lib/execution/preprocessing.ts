import type { workflow } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getActiveWorkflowRecord } from '@sim/platform-authz/workflow'
import { getActivelyBannedUserIds } from '@/lib/auth/ban'
import {
  type SecondaryReservationConstraint,
  secondaryReservationConstraint,
} from '@/lib/billing/calculations/reservation-constraint'
import {
  reserveExecutionSlot,
  UsageReservationUnavailableError,
} from '@/lib/billing/calculations/usage-reservation'
import {
  assertBillingAttributionSnapshot,
  type BillingAttributionSnapshot,
  resolveBillingAttribution,
  resolveSystemBillingAttribution,
} from '@/lib/billing/core/attribution'
import type { HighestPrioritySubscription } from '@/lib/billing/core/plan'
import { getHighestPrioritySubscription } from '@/lib/billing/core/subscription'
import { checkExecutionUsageLimits } from '@/lib/billing/core/usage-gate-cache'
import { ADMISSION_REJECTION_CODE } from '@/lib/core/admission/rejection'
import {
  type AdmissionErrorDescriptor,
  getReservationDenialDescriptor,
  type ReservationDenialReason,
} from '@/lib/core/admission/transient-failure'
import {
  describeRetryableInfrastructureError,
  isRetryableInfrastructureError,
} from '@/lib/core/errors/retryable-infrastructure'
import {
  getExecutionTimeout,
  RESERVATION_TTL_BUFFER_MS,
  resolveAsyncExecutionTimeout,
} from '@/lib/core/execution-limits'
import {
  type ExecutionTimeoutSource,
  recordExecutionTimeoutResolution,
} from '@/lib/core/execution-limits/metrics'
import { RateLimiter } from '@/lib/core/rate-limiter/rate-limiter'
import type { SubscriptionPlan } from '@/lib/core/rate-limiter/types'
import { withDatabaseReadRetry } from '@/lib/db/read-retry'
import { claimBlockedRunLog } from '@/lib/execution/blocked-run-log'
import { LoggingSession, type SessionStartParams } from '@/lib/logs/execution/logging-session'
import {
  isPersonWorkflowRun,
  recordMemberActivity,
} from '@/lib/organizations/member-activity/record'
import {
  readWorkspaceRetirementForWorkflow,
  WORKSPACE_RETIRED_CODE,
  WORKSPACE_RETIRED_MESSAGE,
} from '@/lib/workspaces/retirement/state'
import type { CoreTriggerType } from '@/stores/logs/filters/types'

const logger = createLogger('ExecutionPreprocessing')

const BILLING_ERROR_MESSAGES = {
  BILLING_REQUIRED:
    'Unable to resolve billing account. This workflow cannot execute without a valid billing account.',
  BILLING_ERROR_GENERIC: 'Error resolving billing account',
} as const

const RESERVATION_DENIAL_MESSAGE = {
  payer_concurrency:
    'Too many concurrent executions are in progress for this billing account. Please wait for them to finish and try again.',
  payer_headroom:
    'This billing account has no guaranteed base-charge headroom. Wait for in-progress executions to finish or raise the usage limit.',
  member_headroom:
    'Your organization member usage limit has no guaranteed base-charge headroom. Wait for in-progress executions to finish or ask an administrator to raise your limit.',
  payer_limit_reached:
    "Usage limit reached: the remaining limit can't cover another execution. Please upgrade your plan or raise your usage limit to continue.",
  member_limit_reached:
    "Your organization member usage limit is reached: the remaining limit can't cover another execution. Ask an administrator to raise your limit.",
  workspace_headroom:
    "This workspace's credit budget has no guaranteed base-charge headroom. Wait for in-progress executions to finish or ask a workspace admin to request a higher budget.",
  workspace_limit_reached:
    "This workspace's credit budget is reached: the remaining budget can't cover another execution. Ask a workspace admin to request a higher budget.",
} as const satisfies Record<ReservationDenialReason, string>

export interface PreprocessExecutionOptions {
  workflowId: string
  userId: string
  triggerType: CoreTriggerType
  executionId: string
  /** Reservation identity; defaults to `executionId` for initial executions. */
  reservationId?: string
  requestId: string

  checkRateLimit?: boolean
  /**
   * Which execution token bucket the rate-limit gate debits. Ignored when
   * `checkRateLimit` is false. Defaults to `'sync'` — the historical behavior
   * for every surface, including async-queued v1 runs.
   */
  rateLimitCounter?: 'sync' | 'async'
  /**
   * Also resolve the actor's highest-priority subscription for a caller that paces
   * its own rate limiting. The rate-limit gate resolves it whenever it runs.
   */
  includeActorSubscription?: boolean
  checkDeployment?: boolean
  skipUsageLimits?: boolean
  /**
   * Skip the atomic in-flight concurrency reservation while still enforcing the
   * usage-cost cap. Default: false. Set by surfaces that already bound and pace
   * their own fan-out (e.g. table-cell dispatch, which is row-bounded, async
   * rate-limited, and surfaces a graceful "wait/upgrade" state) so the
   * reservation's 429 can't surface as a hard error there.
   */
  skipConcurrencyReservation?: boolean
  /** Skip execution-log error rows when the caller presents the failure itself. */
  logPreprocessingErrors?: boolean
  /**
   * Skip execution-log error rows ONLY for retryable infrastructure failures
   * (`statusCode >= 500 && retryable`). Set by callers that requeue such
   * failures under the same execution id, so an attempt that will be retried
   * does not leave a terminal failed row behind; the caller passes `false`
   * again on its final attempt so an exhausted retry still records the row.
   */
  suppressRetryableFailureLogs?: boolean
  /**
   * Record at most one admission-gate error row per workflow and gate within
   * the blocked-run log window. Set by unattended surfaces (webhooks, pollers)
   * whose senders resend refused deliveries, so each resend does not write a
   * new execution row and trace archive. Ignored when the caller supplies its
   * own `loggingSession`, which it expects preprocessing to complete.
   */
  throttleErrorLogs?: boolean

  workspaceId?: string
  loggingSession?: LoggingSession
  triggerData?: SessionStartParams['triggerData']
  /** Use the authenticated user as actor for client executions and personal API keys. */
  useAuthenticatedUserAsActor?: boolean
  /**
   * Declares that `userId` names a stored reference — a workflow owner, a chat's
   * creator — rather than someone who just acted, so the suspension gate skips
   * it. Suspending one member must not take down the schedules, webhooks, and
   * deployed chats their teammates depend on merely because that person's name
   * sits on the row.
   *
   * Defaults to false so an unset call site keeps blocking. Withholding the
   * suspended account's personal variables is handled separately, in
   * {@link getExecutionEnvironment}.
   */
  userIdIsStoredReference?: boolean
  /** Pre-fetched workflow row for caller context; preprocessing still re-checks active state. */
  workflowRecord?: WorkflowRecord
  /**
   * Immutable attribution captured by an upstream execution boundary. Background
   * and resume paths pass this through so payer ownership cannot change while
   * work is queued or paused. Only initial execution entry points may omit it
   * and resolve the workspace-selected payer here; serialized boundaries require
   * the previously captured snapshot before calling preprocessing.
   */
  billingAttribution?: BillingAttributionSnapshot
  /** Attempt type used to size its reservation and return the applicable timeout. */
  executionType?: 'sync' | 'async'
  /** Async API-only request cap in seconds. */
  requestedTimeoutSeconds?: number
  /** Absolute active-attempt deadline, when the caller already started its timeout clock. */
  executionDeadlineAt?: number
}

export interface PreprocessExecutionError {
  message: string
  statusCode: number
  code?: string
  retryable?: boolean
  /**
   * How long the caller should wait before retrying, so surfaces can emit
   * `Retry-After`. Set by rate-limit denials from the token bucket, and by
   * admission denials from their descriptor's declared `retryAfterSeconds`.
   */
  retryAfterMs?: number
  cause?: Record<string, unknown>
  /**
   * Set when the workflow's own state refused the run; see {@link isWorkflowStateRejection}.
   * Internal: unlike `code`, no surface copies it onto a response.
   */
  workflowState?: 'not_found' | 'not_attached' | 'not_deployed' | 'retired' | 'moved'
  /**
   * Set when the usage refusal is a billing block (failed payment, dispute) on the actor or
   * payer, not a spent limit. Internal: the wire still carries `USAGE_LIMIT_EXCEEDED`.
   */
  billingBlocked?: boolean
}

/**
 * Carries an admission descriptor's declared retry pacing to the transport,
 * which speaks milliseconds.
 *
 * The descriptors in `lib/core/admission/transient-failure` already decide how
 * long each denial should hold a caller off, but that value used to stop here:
 * only `statusCode`, `code`, and `retryable` were copied onto the preprocess
 * error, so a concurrency denial reached the client as a bare `429` with no
 * `Retry-After` despite the policy layer having named the wait. The transport
 * is not the right place to re-guess a number the policy already owns.
 */
function retryAfterMsFrom(retryAfterSeconds: number | undefined): { retryAfterMs?: number } {
  return retryAfterSeconds === undefined ? {} : { retryAfterMs: retryAfterSeconds * 1000 }
}

export const WORKFLOW_NOT_DEPLOYED_CODE = 'WORKFLOW_NOT_DEPLOYED'

/** A run queued for a workflow that has since moved to another workspace, which it would bill. */
const WORKFLOW_MOVED_CODE = 'WORKFLOW_MOVED'

/** Refuses a run whose workflow moved to another workspace, before anything is billed or logged. */
function refuseMovedWorkflow(requestId: string, workflowId: string): PreprocessExecutionResult {
  logger.info('Workflow moved since this run was queued; execution refused', {
    requestId,
    workflowId,
  })
  return {
    success: false,
    error: {
      message: 'This workflow moved to another workspace after the run was queued',
      statusCode: 409,
      code: WORKFLOW_MOVED_CODE,
      workflowState: 'moved',
    },
  }
}

/** A rate-limit quota denial, distinct from the retryable concurrency-slot 429. */
export const RATE_LIMIT_EXCEEDED_CODE = 'RATE_LIMIT_EXCEEDED'

/**
 * Whether the workflow's own state refused the run: deleted or archived, not attached to a
 * workspace, not deployed, or in a retired workspace. Produced only after a successful read (a
 * failed read is a 5xx), and these rejections write no execution log by design, so callers need
 * not wait for one.
 */
export function isWorkflowStateRejection(
  error: Pick<PreprocessExecutionError, 'workflowState'>
): boolean {
  return error.workflowState !== undefined
}

export interface PreprocessExecutionSuccess {
  success: true
  actorUserId: string
  workflowRecord: WorkflowRecord
  /** Resolved when the rate-limit gate ran or the caller asked for it. */
  actorSubscription?: SubscriptionInfo
  billingAttribution: BillingAttributionSnapshot
  executionTimeout: {
    sync: number
    async: number
  }
}

interface PreprocessExecutionFailure {
  success: false
  error: PreprocessExecutionError
}

export type PreprocessExecutionResult = PreprocessExecutionSuccess | PreprocessExecutionFailure

type WorkflowRecord = typeof workflow.$inferSelect
type SubscriptionInfo = HighestPrioritySubscription

/** The admission gates' lookups for one acting identity and payer. */
interface GateReads {
  actorUserId: string
  billingAttribution: BillingAttributionSnapshot
  bannedUserIds: Promise<string[]>
  actorSubscription: Promise<SubscriptionInfo> | undefined
  usage: Promise<Awaited<ReturnType<typeof checkExecutionUsageLimits>>> | undefined
}

/**
 * Blocks when an identity this run actually acts as has an active ban or
 * blocked email domain.
 *
 * `userId` is a candidate unless the caller declares it a stored reference.
 * The default is deliberately the blocking one: callers overload the
 * parameter, and only the caller knows which kind it passed, so a call site
 * that forgets to say must fail closed rather than silently admit a
 * suspended account.
 *
 * `useAuthenticatedUserAsActor` cannot stand in for that declaration, which
 * an earlier revision of this gate assumed. Resume passes the live
 * authenticated resumer as `userId` and leaves that flag false on purpose —
 * attribution is captured before the pause and must not move — so keying on
 * it excluded exactly the person who just acted.
 *
 * A stored reference being banned must not take down work their teammates
 * still depend on — but it must not lend that person's credentials either,
 * which is why {@link getExecutionEnvironment} drops a suspended identity's
 * personal namespace rather than this gate blocking the whole run.
 */
function banCandidateIds(
  actorUserId: string,
  userId: string,
  userIdIsStoredReference: boolean
): string[] {
  return !userIdIsStoredReference && userId && userId !== 'unknown' && userId !== actorUserId
    ? [actorUserId, userId]
    : [actorUserId]
}

/**
 * The payer and admission-gate reads of one preprocessing pass. None of them
 * depends on the workflow read, so each starts as soon as its own inputs are
 * known — the payer when the caller already knows the workspace, the gates once
 * the actor and payer are known — and runs alongside the workflow read. Callers
 * still consume the results in preprocessing's fixed order, and a read started
 * for inputs the run does not end up using is simply resolved again.
 */
function startAdmissionReads(params: {
  userId: string
  useAuthenticatedUserAsActor: boolean
  userIdIsStoredReference: boolean
  providedBillingAttribution: BillingAttributionSnapshot | undefined
  knownWorkspaceId: string | undefined
  includeSubscription: boolean
  includeUsage: boolean
}) {
  const { userId, useAuthenticatedUserAsActor, providedBillingAttribution, knownWorkspaceId } =
    params

  const resolveAttribution = (workspaceId: string) =>
    useAuthenticatedUserAsActor && userId
      ? withDatabaseReadRetry(
          () => resolveBillingAttribution({ actorUserId: userId, workspaceId }),
          {
            label: 'resolveBillingAttribution',
          }
        )
      : withDatabaseReadRetry(() => resolveSystemBillingAttribution(workspaceId), {
          label: 'resolveSystemBillingAttribution',
        })

  const startGateReads = (
    actorUserId: string,
    billingAttribution: BillingAttributionSnapshot
  ): GateReads => {
    const ids = banCandidateIds(actorUserId, userId, params.userIdIsStoredReference)
    const bannedUserIds = withDatabaseReadRetry(() => getActivelyBannedUserIds(ids), {
      label: 'getActivelyBannedUserIds',
    })
    const actorSubscription = params.includeSubscription
      ? getHighestPrioritySubscription(actorUserId)
      : undefined
    const usage = params.includeUsage
      ? withDatabaseReadRetry(() => checkExecutionUsageLimits(billingAttribution), {
          label: 'checkExecutionUsageLimits',
        })
      : undefined
    // The gates await these inside their own error handling; a run rejected before
    // it reaches them must not leave them unhandled.
    for (const read of [bannedUserIds, actorSubscription, usage]) read?.catch(() => {})
    return { actorUserId, billingAttribution, bannedUserIds, actorSubscription, usage }
  }

  /** A serialized attribution is validated once; a failure surfaces where the payer is read. */
  let providedAttribution: { snapshot: BillingAttributionSnapshot } | { error: unknown } | undefined
  if (providedBillingAttribution) {
    try {
      providedAttribution = {
        snapshot: assertBillingAttributionSnapshot(providedBillingAttribution),
      }
    } catch (error) {
      providedAttribution = { error }
    }
  }

  const earlyAttribution =
    !providedBillingAttribution && knownWorkspaceId
      ? { workspaceId: knownWorkspaceId, attribution: resolveAttribution(knownWorkspaceId) }
      : undefined
  earlyAttribution?.attribution.catch(() => {})

  const earlyGateReads: Promise<GateReads | undefined> = (
    providedAttribution && 'snapshot' in providedAttribution
      ? Promise.resolve(
          startGateReads(providedAttribution.snapshot.actorUserId, providedAttribution.snapshot)
        )
      : earlyAttribution
        ? earlyAttribution.attribution.then((attribution) =>
            attribution.actorUserId
              ? startGateReads(attribution.actorUserId, attribution)
              : undefined
          )
        : Promise.resolve(undefined)
  ).catch(() => undefined)

  return {
    providedAttribution,
    /** The workspace payer, reusing the early read when it was for this workspace. */
    attributionFor: (workspaceId: string) =>
      earlyAttribution?.workspaceId === workspaceId
        ? earlyAttribution.attribution
        : resolveAttribution(workspaceId),
    /** The gate reads, reusing the early ones when they were for this actor and payer. */
    gateReadsFor: async (
      actorUserId: string,
      billingAttribution: BillingAttributionSnapshot
    ): Promise<GateReads> => {
      const early = await earlyGateReads
      return early?.actorUserId === actorUserId && early.billingAttribution === billingAttribution
        ? early
        : startGateReads(actorUserId, billingAttribution)
    },
  }
}

/** A gate refusal's warning, emitted alongside its error row so both share the throttle window. */
interface GateWarning {
  message: string
  fields: Record<string, unknown>
}

export async function preprocessExecution(
  options: PreprocessExecutionOptions
): Promise<PreprocessExecutionResult> {
  const {
    workflowId,
    userId,
    triggerType,
    executionId,
    reservationId = executionId,
    requestId,
    checkRateLimit = triggerType !== 'manual' && triggerType !== 'chat',
    rateLimitCounter = 'sync',
    includeActorSubscription = false,
    checkDeployment = triggerType !== 'manual',
    skipUsageLimits = false,
    skipConcurrencyReservation = false,
    logPreprocessingErrors = true,
    suppressRetryableFailureLogs = false,
    throttleErrorLogs = false,
    workspaceId: providedWorkspaceId,
    loggingSession: providedLoggingSession,
    triggerData,
    useAuthenticatedUserAsActor = false,
    userIdIsStoredReference = false,
    workflowRecord: prefetchedWorkflowRecord,
    billingAttribution: providedBillingAttribution,
    executionType = 'sync',
    requestedTimeoutSeconds,
    executionDeadlineAt,
  } = options

  /** Suppresses log rows when the caller surfaces preprocessing failures itself. */
  const recordPreprocessingError: typeof logPreprocessingError = (args) =>
    logPreprocessingErrors ? logPreprocessingError(args) : Promise.resolve()

  /** True when this failure's log row is deferred to a caller that will requeue it. */
  const isFailureLogSuppressed = (failure: PreprocessExecutionError): boolean =>
    suppressRetryableFailureLogs && failure.statusCode >= 500 && failure.retryable === true

  /**
   * Records an admission gate's warning and error row, at most once per gate and outcome per window
   * when throttled, so a sender redelivering into a refusal does not log every attempt.
   */
  const recordGateFailure = async (
    gate: 'ban' | 'usage' | 'rate-limit' | 'reservation',
    failure: PreprocessExecutionError,
    record: Parameters<typeof logPreprocessingError>[0],
    warning?: GateWarning
  ): Promise<void> => {
    if (isFailureLogSuppressed(failure)) return
    if (
      throttleErrorLogs &&
      logPreprocessingErrors &&
      !providedLoggingSession &&
      !(await claimBlockedRunLog(workflowId, `${gate}:${failure.code ?? failure.statusCode}`))
    ) {
      return
    }
    if (warning)
      logger.warn(warning.message, { requestId, workflowId, triggerType, ...warning.fields })
    await recordPreprocessingError(record)
  }

  logger.debug('Starting execution preprocessing', {
    requestId,
    workflowId,
    userId,
    triggerType,
    executionId,
  })

  if (prefetchedWorkflowRecord && prefetchedWorkflowRecord.id !== workflowId) {
    logger.error('Prefetched workflow record ID mismatch', {
      requestId,
      expected: workflowId,
      received: prefetchedWorkflowRecord.id,
    })
    throw new Error(
      `Prefetched workflow record ID mismatch: expected ${workflowId}, got ${prefetchedWorkflowRecord.id}`
    )
  }

  const admission = startAdmissionReads({
    userId,
    useAuthenticatedUserAsActor,
    userIdIsStoredReference,
    providedBillingAttribution,
    knownWorkspaceId: prefetchedWorkflowRecord?.workspaceId || providedWorkspaceId,
    includeSubscription: checkRateLimit || includeActorSubscription,
    includeUsage: !skipUsageLimits,
  })

  let workflowRecord: WorkflowRecord | null = prefetchedWorkflowRecord ?? null
  if (!workflowRecord) {
    try {
      workflowRecord = await withDatabaseReadRetry(() => getActiveWorkflowRecord(workflowId), {
        label: 'getActiveWorkflowRecord',
      })

      if (!workflowRecord) {
        logger.warn(`Workflow not found: ${workflowId}`, { requestId })

        await recordPreprocessingError({
          workflowId,
          executionId,
          triggerType,
          requestId,
          userId: 'unknown',
          workspaceId: '',
          errorMessage:
            'Workflow not found. The workflow may have been deleted or is no longer accessible.',
          loggingSession: providedLoggingSession,
          triggerData,
        })

        return {
          success: false,
          error: {
            message: 'Workflow not found',
            statusCode: 404,
            workflowState: 'not_found',
          },
        }
      }
    } catch (error) {
      logger.error('Error fetching workflow', { requestId, error, workflowId })

      const failure: PreprocessExecutionError = {
        message: 'Internal error while fetching workflow',
        statusCode: 500,
        retryable: isRetryableInfrastructureError(error),
        cause: describeRetryableInfrastructureError(error),
      }
      if (!isFailureLogSuppressed(failure)) {
        await recordPreprocessingError({
          workflowId,
          executionId,
          triggerType,
          requestId,
          userId: userId || 'unknown',
          workspaceId: providedWorkspaceId || '',
          errorMessage: 'Internal error while fetching workflow',
          loggingSession: providedLoggingSession,
          triggerData,
        })
      }

      return { success: false, error: failure }
    }
  } else if (workflowRecord.archivedAt) {
    logger.warn(`Prefetched workflow is archived: ${workflowId}`, { requestId })
    return {
      success: false,
      error: {
        message: 'Workflow not found',
        statusCode: 404,
        workflowState: 'not_found',
      },
    }
  } else {
    const activeWorkflow = await withDatabaseReadRetry(() => getActiveWorkflowRecord(workflowId), {
      label: 'getActiveWorkflowRecord',
    })
    if (!activeWorkflow) {
      logger.warn(`Workflow archived before execution started: ${workflowId}`, { requestId })
      return {
        success: false,
        error: {
          message: 'Workflow not found',
          statusCode: 404,
          workflowState: 'not_found',
        },
      }
    }
    workflowRecord = activeWorkflow
  }

  const workspaceId = workflowRecord.workspaceId || providedWorkspaceId || ''

  if (!workspaceId) {
    logger.warn(`Workflow ${workflowId} has no workspaceId; execution blocked`, { requestId })
    return {
      success: false,
      error: {
        message:
          'This workflow is not attached to a workspace. Personal workflows are deprecated and cannot execute.',
        statusCode: 403,
        workflowState: 'not_attached',
      },
    }
  }

  /**
   * A run queued with a payer of another workspace was queued before the workflow moved out of
   * it. It is refused before anything is resolved for the workspace it is in now, and leaves no log
   * there: it was never that workspace's run.
   */
  if (providedBillingAttribution && providedBillingAttribution.workspaceId !== workspaceId) {
    return refuseMovedWorkflow(requestId, workflowId)
  }

  /**
   * Nothing runs in a retired workspace. Refused with no execution log and a code unattended
   * senders do not count as a failure, so its triggers are untouched when it is restored.
   */
  let placement: Awaited<ReturnType<typeof readWorkspaceRetirementForWorkflow>>
  try {
    placement = await withDatabaseReadRetry(
      () => readWorkspaceRetirementForWorkflow(workspaceId, workflowId),
      { label: 'readWorkspaceRetirementForWorkflow' }
    )
  } catch (error) {
    logger.error('Error reading workspace retirement', { requestId, error, workflowId })
    const failure: PreprocessExecutionError = {
      message: 'Internal error while fetching workflow',
      statusCode: 500,
      retryable: isRetryableInfrastructureError(error),
      cause: describeRetryableInfrastructureError(error),
    }
    if (!isFailureLogSuppressed(failure)) {
      await recordPreprocessingError({
        workflowId,
        executionId,
        triggerType,
        requestId,
        userId: userId || 'unknown',
        workspaceId,
        errorMessage: 'Internal error while fetching workflow',
        loggingSession: providedLoggingSession,
        triggerData,
      })
    }
    return { success: false, error: failure }
  }
  /** Moved since the workflow was read above, so nothing resolved so far is its workspace's. */
  if (
    placement.workflowWorkspaceId !== undefined &&
    placement.workflowWorkspaceId !== workflowRecord.workspaceId
  ) {
    return refuseMovedWorkflow(requestId, workflowId)
  }
  if (placement.retired) {
    logger.info('Workflow is in a retired workspace; execution refused', { requestId, workflowId })
    return {
      success: false,
      error: {
        message: WORKSPACE_RETIRED_MESSAGE,
        statusCode: 403,
        code: WORKSPACE_RETIRED_CODE,
        workflowState: 'retired',
      },
    }
  }

  /** Undeployed workflows are rejected without creating an execution or cost log. */
  if (checkDeployment && !workflowRecord.isDeployed) {
    logger.warn(`Workflow not deployed: ${workflowId}`, { requestId })

    return {
      success: false,
      error: {
        message: 'Workflow is not deployed',
        statusCode: 403,
        code: WORKFLOW_NOT_DEPLOYED_CODE,
        workflowState: 'not_deployed',
      },
    }
  }

  /** Resolves the initiating actor and exact workspace payer. */
  let actorUserId: string | null = null
  let billingAttribution: BillingAttributionSnapshot | null = null

  try {
    const { providedAttribution } = admission
    if (providedAttribution) {
      if ('error' in providedAttribution) throw providedAttribution.error
      const validatedAttribution = providedAttribution.snapshot
      if (validatedAttribution.workspaceId !== workspaceId) {
        throw new Error(
          `Billing attribution workspace mismatch: expected ${workspaceId}, received ${validatedAttribution.workspaceId}`
        )
      }
      actorUserId = validatedAttribution.actorUserId
      billingAttribution = validatedAttribution
      logger.debug('Reusing serialized billing attribution', {
        requestId,
        actorUserId,
        billingEntity: billingAttribution.billingEntity,
      })
    }

    if (!actorUserId && useAuthenticatedUserAsActor && userId) {
      actorUserId = userId
      logger.debug(`Using authenticated user as actor: ${actorUserId}`, { requestId })
    }

    if (!actorUserId) {
      billingAttribution = await admission.attributionFor(workspaceId)
      actorUserId = billingAttribution.actorUserId
      logger.debug('Using atomically resolved system actor and payer', {
        requestId,
        actorUserId,
        billingEntity: billingAttribution.billingEntity,
      })
    }

    if (!actorUserId) {
      const errorLogUserId = userId || 'unknown'
      logger.warn(BILLING_ERROR_MESSAGES.BILLING_REQUIRED, {
        requestId,
        workflowId,
        workspaceId,
      })

      await recordPreprocessingError({
        workflowId,
        executionId,
        triggerType,
        requestId,
        userId: errorLogUserId,
        workspaceId,
        errorMessage: BILLING_ERROR_MESSAGES.BILLING_REQUIRED,
        loggingSession: providedLoggingSession,
        triggerData,
      })

      return {
        success: false,
        error: {
          message: 'Unable to resolve billing account',
          statusCode: 500,
        },
      }
    }

    if (!billingAttribution) {
      billingAttribution = await admission.attributionFor(workspaceId)
    }
  } catch (error) {
    logger.error('Error resolving billing attribution', { requestId, error, workflowId })
    const errorLogUserId = userId || 'unknown'
    const failure: PreprocessExecutionError = {
      message: 'Error resolving billing account',
      statusCode: 500,
      retryable: isRetryableInfrastructureError(error),
      cause: describeRetryableInfrastructureError(error),
    }
    if (!isFailureLogSuppressed(failure)) {
      await recordPreprocessingError({
        workflowId,
        executionId,
        triggerType,
        requestId,
        userId: errorLogUserId,
        workspaceId,
        errorMessage: BILLING_ERROR_MESSAGES.BILLING_ERROR_GENERIC,
        loggingSession: providedLoggingSession,
        triggerData,
      })
    }

    return { success: false, error: failure }
  }

  const plan = billingAttribution.payerSubscription?.plan as SubscriptionPlan | undefined
  const policyAsyncTimeout = getExecutionTimeout(
    plan,
    'async',
    billingAttribution.payerSubscription?.enterpriseWorkflowExecutionTimeoutSeconds
  )
  const executionTimeout = {
    sync: getExecutionTimeout(plan, 'sync'),
    async: resolveAsyncExecutionTimeout(policyAsyncTimeout, requestedTimeoutSeconds),
  }

  /**
   * A failing gate's deferred outcome: the response to return, plus an optional
   * error-log write to flush before returning. Evaluated in precedence order.
   */
  interface GateFailure {
    response: PreprocessExecutionFailure
    recordError?: Parameters<typeof recordPreprocessingError>[0]
    warning?: GateWarning
  }

  /** Usage figures captured by the read gate and reused by the atomic reservation. */
  interface UsageSnapshot {
    currentUsage: number
    limit: number
    constraint?: SecondaryReservationConstraint
  }

  const gateReads = await admission.gateReadsFor(actorUserId, billingAttribution)

  const banCheck = (async (): Promise<GateFailure | null> => {
    try {
      const bannedUserIds = await gateReads.bannedUserIds
      if (bannedUserIds.length > 0) {
        return {
          warning: { message: 'Execution blocked: banned account', fields: { bannedUserIds } },
          response: {
            success: false,
            error: {
              message: 'Account suspended',
              statusCode: 403,
              code: ADMISSION_REJECTION_CODE.ACCOUNT_SUSPENDED,
            },
          },
          recordError: {
            workflowId,
            executionId,
            triggerType,
            requestId,
            userId: actorUserId,
            workspaceId,
            errorMessage: 'This account has been suspended. Workflow executions are blocked.',
            loggingSession: providedLoggingSession,
            triggerData,
          },
        }
      }
      return null
    } catch (error) {
      logger.error('Error checking account ban status', { requestId, error, actorUserId })

      return {
        response: {
          success: false,
          error: {
            message: 'Unable to verify account status. Execution blocked for security.',
            statusCode: 500,
            retryable: isRetryableInfrastructureError(error),
            cause: describeRetryableInfrastructureError(error),
          },
        },
        recordError: {
          workflowId,
          executionId,
          triggerType,
          requestId,
          userId: actorUserId,
          workspaceId,
          errorMessage: 'Unable to verify account status. Execution blocked for security.',
          loggingSession: providedLoggingSession,
          triggerData,
        },
      }
    }
  })()

  /**
   * Returns the usage failure and reservation snapshot together so concurrent
   * read gates do not communicate through mutable outer state.
   */
  const usageCheckTask = (async (): Promise<{
    failure: GateFailure | null
    snapshot: UsageSnapshot | null
  }> => {
    if (!gateReads.usage) return { failure: null, snapshot: null }
    let snapshot: UsageSnapshot | null = null
    try {
      const usageCheck = await gateReads.usage
      snapshot = usageCheck.payerUsage
        ? {
            ...usageCheck.payerUsage,
            constraint: secondaryReservationConstraint(billingAttribution, usageCheck),
          }
        : null
      if (usageCheck.isExceeded) {
        return {
          failure: {
            warning: {
              message: 'Attributed usage gate blocked actor',
              fields: {
                actorUserId,
                currentUsage: snapshot?.currentUsage,
                limit: snapshot?.limit,
                scope: usageCheck.scope,
              },
            },
            response: {
              success: false,
              error: {
                message:
                  usageCheck.message ||
                  'Usage limit exceeded. Please upgrade your plan to continue.',
                statusCode: 402,
                // An unreadable ledger fails closed; that is no verdict on the payer, so senders retry.
                ...(usageCheck.reason === 'usage_unavailable'
                  ? { retryable: true }
                  : { code: ADMISSION_REJECTION_CODE.USAGE_LIMIT_EXCEEDED }),
                ...(usageCheck.reason === 'billing_blocked' ? { billingBlocked: true } : {}),
              },
            },
            recordError: {
              workflowId,
              executionId,
              triggerType,
              requestId,
              userId: actorUserId,
              workspaceId,
              errorMessage:
                usageCheck.message ||
                `Usage limit exceeded: $${snapshot?.currentUsage.toFixed(2) ?? '0.00'} used of $${snapshot?.limit.toFixed(2) ?? '0.00'} limit. Please upgrade your plan to continue.`,
              loggingSession: providedLoggingSession,
              triggerData,
            },
          },
          snapshot,
        }
      }
      return { failure: null, snapshot }
    } catch (error) {
      logger.error('Error checking usage limits', { requestId, error, actorUserId })

      return {
        failure: {
          response: {
            success: false,
            error: {
              message: 'Unable to determine usage limits. Execution blocked for security.',
              statusCode: 500,
              retryable: isRetryableInfrastructureError(error),
              cause: describeRetryableInfrastructureError(error),
            },
          },
          recordError: {
            workflowId,
            executionId,
            triggerType,
            requestId,
            userId: actorUserId,
            workspaceId,
            errorMessage:
              'Unable to determine usage limits. Execution blocked for security. Please contact support.',
            loggingSession: providedLoggingSession,
            triggerData,
          },
        },
        snapshot,
      }
    }
  })()

  /**
   * Ban, subscription, and usage checks are read-only and start together. Their
   * completion order must not affect the fixed ban → usage rejection precedence.
   */
  const [banFailure, actorSubscription, usageResult] = await Promise.all([
    banCheck,
    gateReads.actorSubscription,
    usageCheckTask,
  ])

  /**
   * Rate limiting consumes a token, so it remains sequential and runs only after
   * the ban and usage gates pass.
   */
  const runRateLimitGate = async (): Promise<GateFailure | null> => {
    if (!checkRateLimit) return null
    try {
      const rateLimiter = new RateLimiter()
      const info = await rateLimiter.checkRateLimitWithSubscription(
        actorUserId,
        actorSubscription ?? null,
        triggerType,
        rateLimitCounter === 'async'
      )

      if (!info.allowed) {
        return {
          warning: {
            message: 'Rate limit exceeded',
            fields: { actorUserId, remaining: info.remaining, resetAt: info.resetAt },
          },
          response: {
            success: false,
            error: {
              message: `Rate limit exceeded. Please try again later.`,
              statusCode: 429,
              /**
               * Distinguishes quota exhaustion from the concurrency-slot 429
               * (`EXECUTION_CONCURRENCY_LIMIT`, retryable in seconds) — the two
               * need different caller behavior.
               */
              code: RATE_LIMIT_EXCEEDED_CODE,
              retryAfterMs: info.retryAfterMs ?? Math.max(0, info.resetAt.getTime() - Date.now()),
            },
          },
          recordError: {
            workflowId,
            executionId,
            triggerType,
            requestId,
            userId: actorUserId,
            workspaceId,
            errorMessage: `Rate limit exceeded. ${info.remaining} requests remaining. Resets at ${info.resetAt.toISOString()}.`,
            loggingSession: providedLoggingSession,
            triggerData,
          },
        }
      }
      return null
    } catch (error) {
      logger.error('Error checking rate limits', { requestId, error, actorUserId })

      return {
        response: {
          success: false,
          error: {
            message: 'Error checking rate limits',
            statusCode: 500,
            retryable: isRetryableInfrastructureError(error),
            cause: describeRetryableInfrastructureError(error),
          },
        },
        recordError: {
          workflowId,
          executionId,
          triggerType,
          requestId,
          userId: actorUserId,
          workspaceId,
          errorMessage: 'Error checking rate limits. Execution blocked for safety.',
          loggingSession: providedLoggingSession,
          triggerData,
        },
      }
    }
  }

  const usageSnapshot = usageResult.snapshot

  const readGateFailure = banFailure ?? usageResult.failure
  if (readGateFailure) {
    if (readGateFailure.recordError) {
      await recordGateFailure(
        banFailure ? 'ban' : 'usage',
        readGateFailure.response.error,
        readGateFailure.recordError,
        readGateFailure.warning
      )
    }
    return readGateFailure.response
  }

  const rateLimitFailure = await runRateLimitGate()
  if (rateLimitFailure) {
    if (rateLimitFailure.recordError) {
      await recordGateFailure(
        'rate-limit',
        rateLimitFailure.response.error,
        rateLimitFailure.recordError,
        rateLimitFailure.warning
      )
    }
    return rateLimitFailure.response
  }

  /**
   * Cost lands only after execution, so the atomic reservation closes the
   * check-then-use race for concurrent uncosted work. It runs last to ensure an
   * earlier rejection cannot leave a slot held.
   */
  if (!skipUsageLimits && !skipConcurrencyReservation && usageSnapshot) {
    try {
      const reservation = await reserveExecutionSlot({
        billingEntity: billingAttribution.billingEntity,
        reservationId,
        plan: billingAttribution.payerSubscription?.plan,
        enterpriseConcurrencyLimit:
          billingAttribution.payerSubscription?.enterpriseConcurrencyLimit,
        currentUsage: usageSnapshot.currentUsage,
        limit: usageSnapshot.limit,
        ...(executionTimeout[executionType] > 0
          ? {
              expiresAt:
                (executionDeadlineAt ?? Date.now() + executionTimeout[executionType]) +
                RESERVATION_TTL_BUFFER_MS,
            }
          : {}),
        constraint: usageSnapshot.constraint,
      })

      if (!reservation.reserved) {
        /**
         * Widened to the declared interface so the optional `retryAfterSeconds`
         * is readable: the const descriptors narrow to literal shapes where the
         * non-retryable 402 members simply omit the key.
         */
        const descriptor: AdmissionErrorDescriptor = getReservationDenialDescriptor(
          reservation.reason
        )
        const message = RESERVATION_DENIAL_MESSAGE[reservation.reason]
        const failure: PreprocessExecutionError = {
          message,
          statusCode: descriptor.statusCode,
          code: descriptor.code,
          retryable: descriptor.retryable,
          ...retryAfterMsFrom(descriptor.retryAfterSeconds),
          cause: {
            code: descriptor.code,
            constraint: reservation.reason,
          },
        }
        await recordGateFailure(
          'reservation',
          failure,
          {
            workflowId,
            executionId,
            triggerType,
            requestId,
            userId: actorUserId,
            workspaceId,
            errorMessage: message,
            loggingSession: providedLoggingSession,
            triggerData,
          },
          {
            message: 'Admission reservation full',
            fields: { actorUserId, constraint: reservation.reason },
          }
        )

        return { success: false, error: failure }
      }
    } catch (error) {
      logger.error('Admission reservation infrastructure unavailable', {
        requestId,
        error,
        actorUserId,
      })
      const unavailable =
        error instanceof UsageReservationUnavailableError
          ? error
          : new UsageReservationUnavailableError(
              'Usage admission is temporarily unavailable. Please retry.',
              error
            )
      return {
        success: false,
        error: {
          message: unavailable.message,
          statusCode: unavailable.statusCode,
          code: unavailable.code,
          retryable: unavailable.retryable,
          ...retryAfterMsFrom(unavailable.retryAfterSeconds),
          cause: {
            code: unavailable.code,
          },
        },
      }
    }
  }

  logger.debug('All preprocessing checks passed', {
    requestId,
    workflowId,
    actorUserId,
    triggerType,
  })

  const requestedTimeoutMs = requestedTimeoutSeconds ? requestedTimeoutSeconds * 1000 : undefined
  const timeoutSource: ExecutionTimeoutSource =
    executionType === 'async' &&
    requestedTimeoutMs !== undefined &&
    (policyAsyncTimeout === 0 || requestedTimeoutMs < policyAsyncTimeout)
      ? 'async_request_override'
      : executionType === 'async' &&
          plan?.toLowerCase() === 'enterprise' &&
          billingAttribution.payerSubscription?.enterpriseWorkflowExecutionTimeoutSeconds !==
            undefined
        ? 'enterprise_metadata'
        : executionTimeout[executionType] === 0
          ? 'unbounded'
          : 'plan_default'
  recordExecutionTimeoutResolution({
    source: timeoutSource,
    executionType,
    effectiveTimeoutMs: executionTimeout[executionType],
  })
  if (isPersonWorkflowRun(useAuthenticatedUserAsActor, triggerType) && userId && workspaceId) {
    recordMemberActivity({
      userId,
      surface: 'workflows',
      scope: { kind: 'workspace', workspaceId },
    })
  }

  return {
    success: true,
    actorUserId,
    workflowRecord,
    actorSubscription,
    billingAttribution,
    executionTimeout,
  }
}

/**
 * Helper function to log preprocessing errors to the database
 *
 * This ensures users can see why their workflow execution was blocked.
 */
async function logPreprocessingError(params: {
  workflowId: string
  executionId: string
  triggerType: string
  requestId: string
  userId: string
  workspaceId: string
  errorMessage: string
  loggingSession?: LoggingSession
  triggerData?: SessionStartParams['triggerData']
}): Promise<void> {
  const {
    workflowId,
    executionId,
    triggerType,
    requestId,
    userId,
    workspaceId,
    errorMessage,
    loggingSession,
    triggerData,
  } = params

  if (!workspaceId) {
    logger.warn('Cannot log preprocessing error: no workspaceId available', {
      requestId,
      workflowId,
      executionId,
      errorMessage,
    })
    return
  }

  try {
    const session =
      loggingSession || new LoggingSession(workflowId, executionId, triggerType, requestId)

    await session.safeStart({
      userId,
      workspaceId,
      variables: {},
      triggerData,
    })

    await session.safeCompleteWithError({
      error: {
        message: errorMessage,
        stackTrace: undefined,
      },
      traceSpans: [],
      skipCost: true,
    })
  } catch (error) {
    logger.error('Failed to log preprocessing error', { requestId, error, workflowId, executionId })
  }
}
