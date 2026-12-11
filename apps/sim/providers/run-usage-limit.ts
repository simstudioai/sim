import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { readMidRunUsageVerdict, runCapEnforcement } from '@/lib/billing/core/mid-run-usage'
import { lowerSpendHold } from '@/lib/billing/core/spend-holds'
import { NEAR_LIMIT_USAGE_GATE_TTL_MS } from '@/lib/billing/core/usage-gate-cache'
import { resolveUsageUpgradePayload } from '@/lib/billing/usage-upgrade'
import { isBillingEnabled, isHosted } from '@/lib/core/config/env-flags'
import { markFailureKind } from '@/lib/core/errors/failure-log'
import { NonRetryableExecutionError } from '@/lib/execution/non-retryable-error'
import type { ConversationUsageTotal } from '@/lib/memory/conversation-types'
import type { UnrecordedModelCost } from '@/executor/types'
import { attachTrustedExecutionCost } from '@/executor/utils/errors'
import type { ModelCost } from '@/providers/cost-policy'
import type { TokenUsageCost } from '@/providers/pricing'
import type { ProviderRuntimeContext } from '@/providers/runtime-context'

const logger = createLogger('RunUsageLimit')

/**
 * A run stopped at its payer's usage limit. Providers pass it through unwrapped (see
 * `isConversationContextError`), so it keeps its billed cost and is never retried.
 */
export class RunUsageLimitError extends NonRetryableExecutionError {
  constructor(message: string) {
    super(message)
    this.name = 'RunUsageLimitError'
  }
}

export function addSettledCost(settledCost: TokenUsageCost, cost: TokenUsageCost): void {
  settledCost.input += cost.input
  settledCost.output += cost.output
  settledCost.total += cost.total
}

/**
 * Adds a resumed Agent turn's journaled model spend to its run's unrecorded total, once per turn.
 * Steps an earlier attempt journaled in another process were never counted by this run, while a
 * turn this run already opened (a fallback model, a block retry) holds steps it counted as they
 * settled. Journaled tool costs are left out, as settled ones are.
 */
export function recordJournaledModelCost(
  runtime: ProviderRuntimeContext,
  turnId: string | undefined,
  usage: ConversationUsageTotal
): void {
  const unrecorded = runtime.executionContext?.unrecordedModelCost
  if (!unrecorded || !turnId) return
  unrecorded.countedTurnIds ??= new Set()
  if (unrecorded.countedTurnIds.has(turnId)) return
  unrecorded.countedTurnIds.add(turnId)
  unrecorded.total += usage.cost.total - usage.cost.toolCost
}

/**
 * Adds a settled model step's billed cost to its request's and its run's running totals. Tool
 * costs reach only the request's: a workflow tool's child already spends against the run's.
 */
export function recordModelStepCost(
  runtime: ProviderRuntimeContext | undefined,
  cost: ModelCost
): void {
  if (!runtime) return
  if (runtime.settledCost) addSettledCost(runtime.settledCost, cost)
  const unrecorded = runtime.executionContext?.unrecordedModelCost
  if (!unrecorded) return
  unrecorded.total += cost.total
  holdCallCost(runtime, unrecorded, 0)
  void lowerRunHold(runtime, unrecorded)
}

/**
 * Drops the request's in-flight call estimate when its call fails without settling, from the
 * run's total and from its shared hold, so a fallback call is not refused over spend that never
 * happened.
 */
export async function releaseHeldCallCost(runtime: ProviderRuntimeContext): Promise<void> {
  const unrecorded = runtime.executionContext?.unrecordedModelCost
  if (!unrecorded || !runtime.heldCallCost) return
  holdCallCost(runtime, unrecorded, 0)
  await lowerRunHold(runtime, unrecorded)
}

/**
 * Brings the run's shared hold down to what it has spent plus the calls it still has in flight,
 * once one of them settles or fails, so between calls the payer's other runs are not refused over
 * a worst case that is over. A hold that cannot be lowered stays higher than needed until the
 * run's next call.
 */
async function lowerRunHold(
  runtime: ProviderRuntimeContext,
  unrecorded: UnrecordedModelCost
): Promise<void> {
  const attribution = runtime.executionContext?.metadata.billingAttribution
  const holderId = unrecorded.spendHoldId
  if (!isHosted || !isBillingEnabled || !holderId || !attribution) return
  if (runCapEnforcement(attribution) !== 'strict') return
  const amount = runHoldAmount(unrecorded)
  await lowerSpendHold(attribution.billingEntity, { holderId, amount }).catch((error) =>
    logger.warn('Spend hold could not be lowered', { error: getErrorMessage(error) })
  )
}

/** What the run has spent that its payer's ledger does not hold yet, plus its calls in flight. */
function runHoldAmount(unrecorded: UnrecordedModelCost): number {
  return unrecorded.total + (unrecorded.heldCallCost ?? 0)
}

/** Replaces the request's in-flight call estimate in its run's total of them. */
function holdCallCost(
  runtime: ProviderRuntimeContext,
  unrecorded: UnrecordedModelCost,
  callCost: number
): void {
  unrecorded.heldCallCost = (unrecorded.heldCallCost ?? 0) - (runtime.heldCallCost ?? 0) + callCost
  runtime.heldCallCost = callCost
}

/**
 * Stops a capped workflow run ({@link runCapEnforcement}: free plan, trial or sponsorship) before
 * its next model call once the payer's
 * recorded usage plus the run's own unrecorded model spend reaches its limit. A run's cost reaches
 * the ledger only with its log, so admission alone would let one run keep calling models long past
 * the limit, and a capped payer's spend past its limit is never billed. Any other paid payer's
 * overshoot is billed as overage or covered by its contract, so its runs are left to admission
 * and never read here.
 *
 * That spend is invisible to the payer's other runs, so the run also holds it plus `nextCallCost`,
 * the worst case of the call about to start (`reserveSpendHold`).
 *
 * Reads nothing until the run has spent or is about to, then the payer's ledger. A gate that
 * cannot answer stops the run as if the limit were spent. A blocked account lets the run continue
 * and is not read again for {@link NEAR_LIMIT_USAGE_GATE_TTL_MS}: the next admission refuses it
 * with blocked-account copy rather than the upgrade card. The stop is not retried,
 * it carries the cost of the request's settled steps and tool calls so the stopped block is
 * billed for them, and it is attributed to the user so it logs at info, not error.
 */
export async function assertRunWithinUsageLimit(
  runtime: ProviderRuntimeContext | undefined,
  nextCallCost?: () => number
): Promise<void> {
  const executionContext = runtime?.executionContext
  if (!runtime || !executionContext) return
  const attribution = executionContext.metadata.billingAttribution
  const unrecorded = executionContext.unrecordedModelCost
  if (
    !attribution ||
    !unrecorded ||
    runCapEnforcement(attribution) === 'none' ||
    executionContext.abortSignal?.aborted ||
    Date.now() < (unrecorded.readDeferredUntil ?? 0)
  ) {
    return
  }
  const { spendHoldId } = unrecorded
  if (spendHoldId) holdCallCost(runtime, unrecorded, nextCallCost?.() ?? 0)
  if (runHoldAmount(unrecorded) <= 0) return
  const hold = spendHoldId
    ? { holderId: spendHoldId, amount: () => runHoldAmount(unrecorded) }
    : undefined

  const verdict = await readMidRunUsageVerdict(attribution, unrecorded.total, {
    uncachedForCappedPayer: true,
    hold,
  })
  // A run cancelled during the read keeps its cancellation; the provider call then aborts.
  if (verdict.status === 'within' || executionContext.abortSignal?.aborted) return
  if (verdict.status === 'blocked') {
    unrecorded.readDeferredUntil = Date.now() + NEAR_LIMIT_USAGE_GATE_TTL_MS
    return
  }

  const exceeded = verdict.status === 'exceeded' ? verdict : undefined
  const { message } = await resolveUsageUpgradePayload(
    attribution.actorUserId,
    exceeded?.payer ?? attribution,
    exceeded?.scope
  )
  // The refused call never starts, so it holds nothing.
  holdCallCost(runtime, unrecorded, 0)
  const error = markFailureKind(new RunUsageLimitError(message), 'user')
  if (runtime.settledCost?.total) attachTrustedExecutionCost(error, runtime.settledCost)
  throw error
}
