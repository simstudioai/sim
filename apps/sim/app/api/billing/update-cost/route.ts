import type { Span } from '@opentelemetry/api'
import { db } from '@sim/db'
import { createLogger } from '@sim/logger'
import { getPostgresConstraintName, getPostgresErrorCode, toError } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import {
  type BillingUpdateCostResponse,
  type BillingUsageVerdict,
  billingUpdateCostContract,
} from '@/lib/api/contracts/subscription'
import { parseRequest } from '@/lib/api/server'
import { recordOriginalPeriodProducerUsage } from '@/lib/billing/accounting/producer-observations'
import {
  type AccountBillingDecision,
  BILLING_ACCOUNT_DECISION_HEADER,
  BILLING_ATTRIBUTION_HEADER,
  BILLING_REQUEST_ID_HEADER,
  type BillingAttributionSnapshot,
  COPILOT_BILLING_PROTOCOL,
  COPILOT_BILLING_PROTOCOL_HEADER,
  type CopilotBillingProtocol,
  requireAccountBillingDecisionHeader,
  requireBillingCallbackAttribution,
  resolveLegacyV0BillingAttribution,
  toBillingContext,
} from '@/lib/billing/core/attribution'
import {
  isCappedRunPayer,
  type MidRunUsageVerdict,
  readMidRunAccountUsageVerdict,
  readMidRunUsageVerdict,
} from '@/lib/billing/core/mid-run-usage'
import {
  type CumulativeUsageContextField,
  CumulativeUsageContextMismatchError,
  CumulativeUsageInFlightError,
  CumulativeUsagePeriodClosedError,
  recordCumulativeUsage,
} from '@/lib/billing/core/usage-log'
import {
  getSponsoredAllowanceContext,
  sponsorshipUsagePeriod,
} from '@/lib/billing/sponsorships/allowance'
import {
  checkAndBillOverageThreshold,
  checkAndBillPayerOverageThreshold,
  ThresholdSettlementError,
} from '@/lib/billing/threshold-billing'
import { resolveUsageUpgradePayload } from '@/lib/billing/usage-upgrade'
import { isBillingEnabled, isHosted } from '@/lib/core/config/env-flags'
import { withinDeadline } from '@/lib/core/utils/deadline'
import { generateRequestId } from '@/lib/core/utils/request'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { BillingInFlightCode } from '@/lib/mothership/generated/billing'
import { BILLING_CALLBACK_OUTCOME } from '@/lib/mothership/generated/billing-protocol-v1'
import { recordJobRunSpend } from '@/lib/mothership/jobs/budget'
import { BillingRouteOutcome } from '@/lib/mothership/observability/trace-attribute-values'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import { checkInternalApiKey } from '@/lib/mothership/request/http'
import { withIncomingWorkerSpan } from '@/lib/mothership/request/otel'

const logger = createLogger('BillingUpdateCostAPI')
/**
 * How long a cost callback waits on the payer's standing. The worker gives up on the whole
 * callback after 15 s, and a cold gate read can wait on the ledger far longer; past this a free
 * payer's callback answers exceeded and a paid payer's not-exceeded. The abandoned read keeps
 * running, and the next step or re-check reads a refusal again.
 */
const USAGE_STANDING_TIMEOUT_MS = 1000

const RETRYABLE_SETTLEMENT_RESPONSE = {
  code: 'BILLING_SETTLEMENT_RETRYABLE',
  error: 'Billing settlement temporarily unavailable',
} as const

function invalidBillingProtocolResponse(requestId: string, span: Span): NextResponse {
  span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.InvalidBody)
  span.setAttribute(TraceAttr.HttpStatusCode, 400)
  return NextResponse.json(
    {
      success: false,
      error: 'Invalid billing protocol',
      requestId,
    },
    { status: 400 }
  )
}

/**
 * Reads the run payer's standing after a cost callback, so a long run stops at its next step
 * once it crosses the limit instead of at its next admission, with the card the worker writes
 * to its log. The payer is the attributed run's, or the one a direct-v1 run was admitted with.
 * A duplicate callback answers too: it is often a retry whose first answer was lost. The charge
 * is already recorded when this runs.
 *
 * A capped payer's spend past its limit is never billed, so its standing is read from the ledger
 * on every callback, and a standing that cannot be read (a gate that cannot answer, or a read
 * that outlasts {@link USAGE_STANDING_TIMEOUT_MS}) pauses the run. A paid payer's admission is
 * cached per payer and actor (briefly once near the limit) and a refusal is always re-read, so
 * most steps cost no ledger read; a standing that cannot be read answers not-exceeded and leaves
 * the refusal to the next step or re-check rather than ending a paying run on a database blip.
 * An exceeded verdict always pauses the run.
 */
async function readUsageStanding(
  userId: string,
  billingAttribution: BillingAttributionSnapshot | undefined,
  accountDecision: AccountBillingDecision | undefined
): Promise<BillingUsageVerdict> {
  const readOptions = { uncachedForCappedPayer: true }
  const payer = billingAttribution ?? accountDecision
  const readVerdict = billingAttribution
    ? () => readMidRunUsageVerdict(billingAttribution, 0, readOptions)
    : accountDecision
      ? () => readMidRunAccountUsageVerdict(accountDecision, readOptions)
      : null
  if (!isHosted || !payer || !readVerdict) return { usageExceeded: false }
  const cappedPayer = isCappedRunPayer(payer)
  let verdict: MidRunUsageVerdict
  try {
    verdict = await withinDeadline(readVerdict, Date.now() + USAGE_STANDING_TIMEOUT_MS)
  } catch {
    logger.warn('Usage standing read outlasted the callback budget', { cappedPayer })
    verdict = { status: 'unknown' }
  }
  if (verdict.status === 'exceeded') {
    return {
      usageExceeded: true,
      usageUpgrade: await resolveUsageUpgradePayload(
        userId,
        billingAttribution ?? verdict.payer,
        verdict.scope
      ),
    }
  }
  // A blocked account is refused at the run's next continuation or re-check, with
  // blocked-account copy rather than the upgrade card.
  if (verdict.status !== 'unknown' || !cappedPayer) return { usageExceeded: false }
  return {
    usageExceeded: true,
    usageUpgrade: await resolveUsageUpgradePayload(userId, {
      billingEntity: payer.billingEntity,
      payerSubscription: null,
    }),
  }
}

/**
 * Adds a scheduled job run's own spend cap to the payer's standing. A payer over its plan limit
 * keeps the plan card; otherwise a job run at its cap pauses with the job's card. A cap that
 * cannot be read answers as the payer's standing alone, like a standing read that fails.
 */
async function withJobRunBudget(
  verdict: BillingUsageVerdict,
  billingRequestId: string | undefined,
  cumulativeCostUsd: number
): Promise<BillingUsageVerdict> {
  if (verdict.usageExceeded || !billingRequestId) return verdict
  try {
    const card = await recordJobRunSpend(billingRequestId, cumulativeCostUsd)
    return card ? { usageExceeded: true, usageUpgrade: card } : verdict
  } catch (error) {
    logger.warn('Job run spend could not be recorded; answering the payer standing alone', {
      error: toError(error).message,
    })
    return verdict
  }
}

function getBillingResolution(
  isMarkerlessLegacy: boolean,
  billingAttribution: BillingAttributionSnapshot | undefined
): 'callback-time-mutable-workspace' | 'callback-time-mutable-account' | 'immutable-envelope' {
  if (!isMarkerlessLegacy) return 'immutable-envelope'
  if (billingAttribution) return 'callback-time-mutable-workspace'
  return 'callback-time-mutable-account'
}

/**
 * POST /api/billing/update-cost
 * Update user cost with a pre-calculated cost value (internal API key auth required)
 *
 * Parented under the worker's span via W3C traceparent propagation. Every
 * mothership request that bills should therefore show the worker's span AND
 * this Sim server span sharing one trace, with
 * the actual usage/overage work nested below.
 */
export const POST = withRouteHandler((req: NextRequest) =>
  withIncomingWorkerSpan(
    req.headers,
    TraceSpan.CopilotBillingUpdateCost,
    {
      [TraceAttr.HttpMethod]: 'POST',
      [TraceAttr.HttpRoute]: '/api/billing/update-cost',
    },
    async (span) => updateCostInner(req, span)
  )
)

async function updateCostInner(req: NextRequest, span: Span): Promise<NextResponse> {
  const requestId = generateRequestId()
  const startTime = Date.now()

  try {
    logger.debug('Update cost request started')

    // Check authentication (internal API key)
    const authResult = checkInternalApiKey(req)
    if (!authResult.success) {
      logger.warn(`Authentication failed: ${authResult.error}`)
      span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.AuthFailed)
      span.setAttribute(TraceAttr.HttpStatusCode, 401)
      return NextResponse.json(
        {
          success: false,
          error: 'Unauthorized',
        },
        { status: 401 }
      )
    }

    if (!isBillingEnabled) {
      span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.BillingDisabled)
      span.setAttribute(TraceAttr.HttpStatusCode, 200)
      return NextResponse.json<BillingUpdateCostResponse>({
        success: true,
        message: 'Billing disabled, cost update skipped',
        usageExceeded: false,
        data: {
          billingEnabled: false,
          processedAt: new Date().toISOString(),
          requestId,
        },
      })
    }

    const parsed = await parseRequest(
      billingUpdateCostContract,
      req,
      {},
      {
        validationErrorResponse: (error) => {
          logger.warn('Invalid request body', {
            errors: error.issues,
          })
          span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.InvalidBody)
          span.setAttribute(TraceAttr.HttpStatusCode, 400)
          return NextResponse.json(
            {
              success: false,
              error: 'Invalid request body',
              details: error.issues,
            },
            { status: 400 }
          )
        },
        invalidJsonResponse: () => {
          span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.InvalidBody)
          span.setAttribute(TraceAttr.HttpStatusCode, 400)
          return NextResponse.json(
            { success: false, error: 'Request body must be valid JSON' },
            { status: 400 }
          )
        },
      }
    )

    if (!parsed.success) return parsed.response

    const {
      userId,
      cost,
      model,
      inputTokens,
      outputTokens,
      source,
      idempotencyKey,
      workspaceId,
      organizationId,
    } = parsed.data.body
    const requestedProtocol = parsed.data.headers?.[COPILOT_BILLING_PROTOCOL_HEADER]
    const billingRequestId = parsed.data.headers?.[BILLING_REQUEST_ID_HEADER]
    const suppliedAttributionHeader = parsed.data.headers?.[BILLING_ATTRIBUTION_HEADER]
    const suppliedAccountDecisionHeader = parsed.data.headers?.[BILLING_ACCOUNT_DECISION_HEADER]
    const isMarkerlessLegacy = requestedProtocol === undefined
    if (isMarkerlessLegacy && isHosted) {
      return invalidBillingProtocolResponse(requestId, span)
    }
    const protocol: CopilotBillingProtocol = requestedProtocol ?? COPILOT_BILLING_PROTOCOL.legacy

    const isModernProtocol =
      protocol === COPILOT_BILLING_PROTOCOL.attributed ||
      protocol === COPILOT_BILLING_PROTOCOL.direct
    const isExplicitLegacyProtocol = requestedProtocol === COPILOT_BILLING_PROTOCOL.legacy
    const isAttributedProtocol = protocol === COPILOT_BILLING_PROTOCOL.attributed
    const isDirectProtocol = protocol === COPILOT_BILLING_PROTOCOL.direct
    if (
      (isModernProtocol &&
        (!billingRequestId || !idempotencyKey || billingRequestId !== idempotencyKey)) ||
      (protocol === COPILOT_BILLING_PROTOCOL.legacy && billingRequestId) ||
      (isExplicitLegacyProtocol && !suppliedAttributionHeader) ||
      (isMarkerlessLegacy &&
        Boolean(
          organizationId ||
            billingRequestId ||
            suppliedAttributionHeader ||
            suppliedAccountDecisionHeader
        )) ||
      (isAttributedProtocol && !suppliedAttributionHeader) ||
      (isDirectProtocol && !suppliedAccountDecisionHeader) ||
      (isDirectProtocol && Boolean(suppliedAttributionHeader)) ||
      (!isDirectProtocol && Boolean(suppliedAccountDecisionHeader))
    ) {
      return invalidBillingProtocolResponse(requestId, span)
    }
    // `@` is reserved for the ledger's per-period rows of one request (`<key>@<n>`).
    if (idempotencyKey?.includes('@')) {
      return invalidBillingProtocolResponse(requestId, span)
    }
    const isMcp = source === 'mcp_copilot'

    span.setAttributes({
      [TraceAttr.UserId]: userId,
      [TraceAttr.GenAiRequestModel]: model,
      [TraceAttr.BillingSource]: source,
      [TraceAttr.BillingCostUsd]: cost,
      [TraceAttr.GenAiUsageInputTokens]: inputTokens,
      [TraceAttr.GenAiUsageOutputTokens]: outputTokens,
      [TraceAttr.BillingIsMcp]: isMcp,
      ...(idempotencyKey ? { [TraceAttr.BillingIdempotencyKey]: idempotencyKey } : {}),
    })

    logger.debug('Processing cost update', {
      userId,
      cost,
      model,
      source,
    })

    let suppliedBillingAttribution: BillingAttributionSnapshot | undefined
    let suppliedAccountDecision: AccountBillingDecision | undefined
    try {
      if (suppliedAttributionHeader) {
        suppliedBillingAttribution = requireBillingCallbackAttribution(req.headers, {
          actorUserId: userId,
          workspaceId,
          ...(organizationId ? { organizationId } : {}),
        })
      }
      if (suppliedAccountDecisionHeader) {
        suppliedAccountDecision = requireAccountBillingDecisionHeader(req.headers)
      }
    } catch {
      return invalidBillingProtocolResponse(requestId, span)
    }

    let billingAttribution = suppliedBillingAttribution
    /**
     * Local self-hosted markerless callbacks have no immutable payer envelope,
     * so they re-resolve a locally known workspace at callback time. Hosted
     * attributed-v1/direct-v1 callbacks can never reach this mutable path.
     */
    if (isMarkerlessLegacy && workspaceId) {
      billingAttribution =
        (await resolveLegacyV0BillingAttribution({
          actorUserId: userId,
          workspaceId,
        })) ?? undefined
    }
    const accountDecision = suppliedAccountDecision
    if (isAttributedProtocol && !billingAttribution) {
      throw new Error(`Immutable ${protocol} billing attribution is missing`)
    }
    if (isDirectProtocol && !accountDecision) {
      throw new Error(`Immutable ${protocol} account billing decision is missing`)
    }
    if (accountDecision && accountDecision.userId !== userId) {
      throw new CumulativeUsageContextMismatchError(`update-cost:${idempotencyKey}`, ['actor'])
    }
    if (billingAttribution) {
      const mismatchedFields: CumulativeUsageContextField[] = []
      if (billingAttribution.actorUserId !== userId) {
        mismatchedFields.push('actor')
      }
      if (
        (isAttributedProtocol && billingAttribution.workspaceId !== (workspaceId ?? null)) ||
        (!isAttributedProtocol && workspaceId && billingAttribution.workspaceId !== workspaceId)
      ) {
        mismatchedFields.push('workspace')
      }
      if (mismatchedFields.length > 0) {
        throw new CumulativeUsageContextMismatchError(
          `update-cost:${idempotencyKey}`,
          mismatchedFields
        )
      }
    }

    const accountingPayer = billingAttribution?.billingEntity ?? accountDecision?.billingEntity
    const resolvedWorkspaceId = isDirectProtocol
      ? undefined
      : (billingAttribution?.workspaceId ?? undefined)
    const billingContext = billingAttribution
      ? toBillingContext(billingAttribution)
      : accountDecision
        ? {
            billingEntity: accountDecision.billingEntity,
            billingPeriod: {
              start: new Date(accountDecision.billingPeriod.start),
              end: new Date(accountDecision.billingPeriod.end),
              ...(accountDecision.billingPeriod.source
                ? { source: accountDecision.billingPeriod.source }
                : {}),
            },
          }
        : undefined

    logger.debug('Billing payer resolved', {
      userId,
      billingProtocol: protocol,
      billingResolution: getBillingResolution(isMarkerlessLegacy, billingAttribution),
      billingPayer: billingContext?.billingEntity ?? { type: 'user', id: userId },
      workspaceId: resolvedWorkspaceId,
    })

    if (billingAttribution?.sponsorship) {
      const sponsor = billingAttribution.sponsorship
      const observations = parsed.data.body.producerCompletions
      if (!observations?.length || accountingPayer?.type !== 'organization')
        return invalidBillingProtocolResponse(requestId, span)
      const ids = new Set(observations.map((item) => item.id))
      if (ids.size !== observations.length) return invalidBillingProtocolResponse(requestId, span)
      const original = await getSponsoredAllowanceContext(
        accountingPayer.id,
        new Date(sponsor.anchor)
      )
      if (
        !original ||
        original.sponsorshipId !== sponsor.id ||
        original.tier !== sponsor.tier ||
        original.seats !== sponsor.seats ||
        original.anchor.toISOString() !== sponsor.anchor
      )
        return invalidBillingProtocolResponse(requestId, span)
      await db.transaction((tx) =>
        recordOriginalPeriodProducerUsage(tx, {
          organizationId: accountingPayer.id,
          userId,
          workspaceId: resolvedWorkspaceId,
          source,
          model,
          observations,
          resolvePeriod: (at) => ({
            ...original,
            period: sponsorshipUsagePeriod(original.anchor, at),
          }),
        })
      )
      const verdict = await withJobRunBudget(
        await readUsageStanding(userId, billingAttribution, accountDecision),
        billingRequestId,
        cost
      )
      return NextResponse.json<BillingUpdateCostResponse>({
        success: true,
        ...verdict,
        data: { userId, cost, processedAt: new Date().toISOString(), requestId },
      })
    }

    /**
     * The worker sends cumulative cost across partial, terminal, and retry flushes.
     * Every accepted callback has a stable key, so the maximum cumulative cost
     * converges on one ledger event without underbilling or double-billing.
     */
    // A run that outlives its admitted Stripe period records later spend in the payer's current
    // period (see `payerSubscriptionId`), so a closed period is never topped up. Reporting-window
    // payers are closed from live anchors, and free payers have no close to miss.
    const rolloverSubscriptionId =
      billingContext?.billingPeriod.source === 'stripe'
        ? (billingAttribution?.payerSubscription?.id ?? accountDecision?.payerSubscriptionId)
        : undefined
    const usageStartedAt = Date.now()
    const result = await recordCumulativeUsage({
      userId,
      workspaceId: resolvedWorkspaceId,
      ...billingContext,
      source,
      model,
      cost,
      eventKey: `update-cost:${idempotencyKey}`,
      metadata: { inputTokens, outputTokens },
      ...(rolloverSubscriptionId ? { payerSubscriptionId: rolloverSubscriptionId } : {}),
    })
    const billed = result.billed
    logger.info('Cumulative cost top-up', {
      userId,
      billingPayer: billingContext?.billingEntity ?? { type: 'user', id: userId },
      workspaceId: resolvedWorkspaceId,
      source,
      model,
      cumulativeCost: cost,
      billedDelta: result.delta,
      newTotal: result.total,
      billed: result.billed,
      durationMs: Date.now() - usageStartedAt,
    })

    // Reconcile the payer's ledger-backed threshold after every cumulative
    // callback, including duplicate retries after a prior settlement failure.
    // Strict error handling lets the worker retry until the committed usage is settled.
    if (billingContext) {
      try {
        await checkAndBillPayerOverageThreshold(billingContext.billingEntity, {
          onError: 'throw',
          expectedBillingPeriod: rolloverSubscriptionId
            ? result.billingPeriod
            : billingContext.billingPeriod,
        })
      } catch (error) {
        // The charge committed while its period was still current (the subscription row was
        // share-locked), so the period's close, which waits out its grace after the rollover,
        // invoices it. Refusing here would make the worker drop the run's later charges.
        if (
          !rolloverSubscriptionId ||
          !(error instanceof ThresholdSettlementError) ||
          error.code !== 'billing_period_elapsed'
        ) {
          throw error
        }
        logger.info('Charge landed in a period that has since rolled over', {
          billingPeriodEnd: result.billingPeriod.end.toISOString(),
        })
      }
    } else {
      await checkAndBillOverageThreshold(userId, undefined, { onError: 'throw' })
    }

    const usageVerdict = await withJobRunBudget(
      await readUsageStanding(userId, billingAttribution, accountDecision),
      billingRequestId,
      cost
    )
    const duration = Date.now() - startTime

    // Same-or-lower cumulative than already recorded: nothing new to bill.
    // Reconciliation has completed, so return the 409 the worker reads as already settled.
    if (!billed) {
      logger.info('Duplicate/non-increasing cumulative cost; no new charge', {
        idempotencyKey,
        userId,
        cost,
      })
      span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.DuplicateIdempotencyKey)
      span.setAttribute(TraceAttr.HttpStatusCode, 409)
      span.setAttribute(TraceAttr.BillingDurationMs, duration)
      return NextResponse.json(
        {
          success: false,
          code: BILLING_CALLBACK_OUTCOME.duplicateBillingEvent.code,
          error: BILLING_CALLBACK_OUTCOME.duplicateBillingEvent.message,
          requestId,
          ...usageVerdict,
        },
        { status: 409 }
      )
    }

    logger.info('Cost update completed successfully', {
      userId,
      duration,
      cost,
      usageExceeded: usageVerdict.usageExceeded,
    })

    span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.Billed)
    span.setAttribute(TraceAttr.HttpStatusCode, 200)
    span.setAttribute(TraceAttr.BillingDurationMs, duration)
    return NextResponse.json<BillingUpdateCostResponse>({
      success: true,
      ...usageVerdict,
      data: {
        userId,
        cost,
        processedAt: new Date().toISOString(),
        requestId,
      },
    })
  } catch (error) {
    const duration = Date.now() - startTime

    const isMarkerlessLegacy = !req.headers.get(COPILOT_BILLING_PROTOCOL_HEADER)
    if (error instanceof CumulativeUsageContextMismatchError && !isMarkerlessLegacy) {
      logger.error('Billing context mismatch', {
        eventKey: error.eventKey,
        mismatchedFields: error.mismatchedFields,
        duration,
      })
      span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.InvalidBody)
      span.setAttribute(TraceAttr.HttpStatusCode, 409)
      span.setAttribute(TraceAttr.BillingDurationMs, duration)
      return NextResponse.json(
        {
          success: false,
          code: BILLING_CALLBACK_OUTCOME.billingContextMismatch.code,
          error: BILLING_CALLBACK_OUTCOME.billingContextMismatch.message,
          requestId,
        },
        { status: 409 }
      )
    }

    /**
     * Another attempt of this request is still being recorded, so this one's outcome is unknown:
     * the caller resends later, and the monotonic top-up applies the higher cumulative once.
     */
    if (error instanceof CumulativeUsageInFlightError) {
      logger.info('Cost update already in flight for this request', {
        eventKey: error.eventKey,
        duration,
      })
      // The closed outcome set has no in-flight value, so the span matches the retryable settlement
      // 503; the body's BILLING_REQUEST_IN_FLIGHT code and the INFO line above tell them apart.
      span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.InternalError)
      span.setAttribute(TraceAttr.HttpStatusCode, 503)
      span.setAttribute(TraceAttr.BillingDurationMs, duration)
      return NextResponse.json(
        {
          success: false,
          code: BillingInFlightCode,
          error: 'Billing request already in flight',
          retryable: true,
          requestId,
        },
        { status: 503, headers: { 'Retry-After': '5' } }
      )
    }

    const pgCode = getPostgresErrorCode(error)
    const pgConstraint = getPostgresConstraintName(error)
    const reconciliationOutcome =
      (error instanceof ThresholdSettlementError && !error.retryable) ||
      error instanceof CumulativeUsagePeriodClosedError
        ? BILLING_CALLBACK_OUTCOME.billingPeriodElapsed
        : pgCode === '23503' && pgConstraint === 'usage_log_user_id_user_id_fk'
          ? BILLING_CALLBACK_OUTCOME.billingUserNotFound
          : undefined

    /** Old markerless clients treat every 409 as a successful duplicate. */
    if (reconciliationOutcome && !isMarkerlessLegacy) {
      logger.warn('Billing callback requires reconciliation', {
        code: reconciliationOutcome.code,
        duration,
        billingProtocol:
          req.headers.get(COPILOT_BILLING_PROTOCOL_HEADER) ?? COPILOT_BILLING_PROTOCOL.legacy,
      })
      span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.ReconciliationRequired)
      span.setAttribute(TraceAttr.HttpStatusCode, 409)
      span.setAttribute(TraceAttr.BillingDurationMs, duration)
      return NextResponse.json(
        {
          success: false,
          code: reconciliationOutcome.code,
          error: reconciliationOutcome.message,
          retryable: false,
          requestId,
        },
        { status: 409 }
      )
    }

    if (error instanceof ThresholdSettlementError) {
      logger.error('Retryable threshold settlement failure', {
        settlementErrorCode: error.code,
        retryable: error.retryable,
        duration,
        billingProtocol:
          req.headers.get(COPILOT_BILLING_PROTOCOL_HEADER) ?? COPILOT_BILLING_PROTOCOL.legacy,
      })
      span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.InternalError)
      span.setAttribute(TraceAttr.HttpStatusCode, 503)
      span.setAttribute(TraceAttr.BillingDurationMs, duration)
      return NextResponse.json(
        {
          success: false,
          ...RETRYABLE_SETTLEMENT_RESPONSE,
          retryable: true,
          requestId,
        },
        {
          status: 503,
          headers: { 'Retry-After': '1' },
        }
      )
    }

    // Surface the underlying Postgres failure (e.g. 23503 FK violation vs a
    // lock timeout) — Drizzle's "Failed query" wrapper alone cannot
    // distinguish them, which made the dead-workspace incident undiagnosable
    // from logs.
    logger.error('Cost update failed', {
      error: toError(error).message,
      ...(pgCode && { pgCode }),
      ...(pgConstraint && { pgConstraint }),
      stack: error instanceof Error ? error.stack : undefined,
      duration,
      billingProtocol:
        req.headers.get(COPILOT_BILLING_PROTOCOL_HEADER) ?? COPILOT_BILLING_PROTOCOL.legacy,
      billingResolution: isMarkerlessLegacy ? 'callback-time-mutable' : 'immutable-envelope',
    })

    // The cumulative top-up runs in a single transaction (and a plain append is
    // a single insert), so a failure here leaves nothing partially committed —
    // a retry re-evaluates the max idempotently. No claim to release.
    span.setAttribute(TraceAttr.BillingOutcome, BillingRouteOutcome.InternalError)
    span.setAttribute(TraceAttr.HttpStatusCode, 500)
    span.setAttribute(TraceAttr.BillingDurationMs, duration)
    return NextResponse.json(
      {
        success: false,
        error: 'Internal server error',
        requestId,
      },
      { status: 500 }
    )
  }
}
