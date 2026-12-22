import {
  type AttributedBillingRequestEnvelope,
  BILLING_ATTRIBUTION_HEADER,
  BILLING_REQUEST_ID_HEADER,
  COPILOT_BILLING_PROTOCOL,
  COPILOT_BILLING_PROTOCOL_HEADER,
  requireBillingCallbackAttribution,
} from '@/lib/billing/core/attribution'
import { readMidRunUsageVerdict, runCapEnforcement } from '@/lib/billing/core/mid-run-usage'
import { isHosted } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  authorizeCopilotChatCallback,
  checkCopilotContinuationBilling,
} from '@/lib/mothership/application/authorize-chat-callback'
import { runHoldsGrants } from '@/lib/mothership/auth/run-authority'
import { BillingAdmissionSchema } from '@/lib/mothership/request/lifecycle/recovery-config'
import type { ExecutionContext } from '@/lib/mothership/request/types'
import { BillingLimitError } from '@/lib/mothership/request/worker/stream'

/** Restores only the original server-owned admission, never a newly selected payer. */
export function restoreBillingAdmission(
  value: unknown,
  scope: { userId: string; workspaceId?: string; organizationId?: string }
) {
  const admission = BillingAdmissionSchema.parse(value)
  const headers = {
    [COPILOT_BILLING_PROTOCOL_HEADER]: COPILOT_BILLING_PROTOCOL.attributed,
    [BILLING_REQUEST_ID_HEADER]: admission.billingRequestId,
    [BILLING_ATTRIBUTION_HEADER]: admission.serializedAttribution,
  }
  const attribution = requireBillingCallbackAttribution(new Headers(headers), {
    actorUserId: scope.userId,
    workspaceId: scope.workspaceId,
    organizationId: scope.organizationId,
  })
  const envelope: AttributedBillingRequestEnvelope = { ...admission, headers }
  return { attribution, envelope }
}

/**
 * Every resumed model leg rechecks authority, account standing, and the original payer's spend.
 * Spend is read through the execution usage gate, so a run under its limit pays no ledger read on
 * most legs while an over-limit payer is re-read and refused. A spent limit is a
 * {@link BillingLimitError}, which the lifecycle turns into the same upgrade card as a refused
 * dispatch; a blocked account is refused as blocked; a usage read that fails lets the leg run.
 */
export async function authorizeLifecycleContinuation(
  context: Pick<
    ExecutionContext,
    | 'userId'
    | 'workspaceId'
    | 'organizationId'
    | 'chatId'
    | 'runId'
    | 'messageId'
    | 'requestMode'
    | 'billingAttribution'
    | 'secretActorUserId'
    | 'userIsActing'
  >
) {
  await authorizeCopilotChatCallback({
    userId: context.userId,
    userIsActing: runHoldsGrants(context),
    workspaceId: context.workspaceId,
    organizationId: context.organizationId,
    chatId: context.chatId,
    delegationId: context.runId ?? context.messageId ?? context.chatId ?? context.userId,
    purpose: 'continuation',
    mode:
      context.requestMode === 'plan'
        ? 'plan'
        : context.requestMode === 'assistant'
          ? 'assistant'
          : 'agent',
  })
  if (isHosted) {
    if (!context.billingAttribution)
      throw new OrchestrationError('forbidden', 'Continuation is missing its billing admission')
    const standing = await checkCopilotContinuationBilling({
      kind: 'attributed',
      attribution: context.billingAttribution,
    })
    if (standing.blocked)
      throw new OrchestrationError('forbidden', 'Continuation billing account is blocked')
    const usage = await readMidRunUsageVerdict(context.billingAttribution)
    if (usage.status === 'blocked')
      throw new OrchestrationError('forbidden', 'Continuation billing account is blocked')
    if (usage.status === 'exceeded') throw new BillingLimitError(context.userId, usage.scope)
    // Nothing pays for a strict payer's spend past its limit, so an unreadable standing refuses it.
    if (usage.status === 'unknown' && runCapEnforcement(context.billingAttribution) === 'strict') {
      throw new BillingLimitError(context.userId)
    }
  }
}
