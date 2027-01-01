import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import type { UsageUpgradePayload } from '@/lib/api/contracts/subscription'
import type { CHAT_PLAN_REQUIRED_UPGRADE } from '@/lib/billing/chat-plan'
import type {
  AccountBillingDecision,
  AttributedUsageLimitsResult,
  BillingAttributionSnapshot,
} from '@/lib/billing/core/attribution'
import { getHighestPrioritySubscription } from '@/lib/billing/core/plan'
import type { BillingEntity } from '@/lib/billing/core/usage-log'
import { isEnterprise, isPaid } from '@/lib/billing/plan-helpers'
import {
  billingPolicy,
  type BillingPolicySponsorship,
  type UsageCapEnforcement,
} from '@/lib/billing/subscriptions/policy'
import { isOrgScopedSubscription, isTrialingSubscription } from '@/lib/billing/subscriptions/utils'

const logger = createLogger('UsageUpgrade')

const UPGRADE_PLAN_MESSAGE =
  "You've reached your usage limit. Please upgrade your plan to continue."

const TRIAL_ALLOWANCE_MESSAGE =
  "You've used the credits included in your free trial. Usage resumes when your trial ends and your plan's full allowance starts, or start your paid plan now under Settings > Subscription."

const SPONSORED_TEAM_MESSAGE =
  "You've reached your organization's usage limit for this billing period. A sponsored plan's limit is fixed — ask an organization owner or admin to contact Sim about adding credit."

const SPONSORED_PILOT_MESSAGE =
  "You've reached your organization's usage limit for this pilot. A sponsored pilot's limit is fixed — ask an organization admin to contact Sim to raise it."

const MEMBER_CAP_MESSAGE =
  "You've reached the usage limit your organization set for you this billing period. Only an organization owner or admin can raise it — please ask them to continue."

const WORKSPACE_BUDGET_MESSAGE =
  'This workspace has used its credit budget for this month. Ask a workspace admin to request a higher budget to continue.'

/**
 * The payer a run is billed to, as the usage card needs it: its billing entity and its
 * subscription's plan and status. An attribution snapshot is one, whose `capEnforcement` tells a
 * sponsorship from a paid plan; a subscription row carries its `sponsorship` record instead.
 */
export interface UsageUpgradePayer {
  readonly billingEntity: Readonly<BillingEntity>
  readonly payerSubscription: {
    readonly plan: string
    readonly status: string | null
    readonly metadata?: unknown
    readonly capEnforcement?: UsageCapEnforcement
    readonly sponsorship?: BillingPolicySponsorship | null
  } | null
}

/**
 * The card for a payer over its usage limit, from what is known about the payer, with no read:
 * a plan upgrade for a free payer; for a trial, which cannot raise its fixed allowance, word that
 * usage resumes when it ends; for a sponsorship, whose limit only Sim raises by adding credit,
 * whom to ask; and for any other paid plan a limit increase naming who can raise it.
 */
function usageLimitCard(payer: UsageUpgradePayer | null): UsageUpgradePayload {
  const subscription = payer?.payerSubscription ?? null
  const plan = subscription?.plan
  if (!plan || !isPaid(plan)) {
    return { reason: 'usage_limit', action: 'upgrade_plan', message: UPGRADE_PLAN_MESSAGE }
  }
  const orgScoped = payer?.billingEntity.type === 'organization'
  const enterprise = isEnterprise(plan)
  if (sponsorshipOf(subscription)) {
    return {
      reason: 'usage_limit',
      action: 'increase_limit',
      message: enterprise ? SPONSORED_PILOT_MESSAGE : SPONSORED_TEAM_MESSAGE,
    }
  }
  if (isTrialingSubscription(subscription)) {
    return { reason: 'usage_limit', action: 'upgrade_plan', message: TRIAL_ALLOWANCE_MESSAGE }
  }
  return paidPayerUsageUpgrade(orgScoped, enterprise)
}

/**
 * Whether a live sponsorship governs the payer: from its sponsorship record when it carries one,
 * otherwise from an attribution's `capEnforcement`, which is strict for a paid plan outside its
 * trial only under a sponsorship ({@link billingPolicy}).
 */
function sponsorshipOf(subscription: NonNullable<UsageUpgradePayer['payerSubscription']>): boolean {
  if (subscription.sponsorship !== undefined) {
    return billingPolicy(subscription, subscription.sponsorship).sponsorship !== null
  }
  return (
    subscription.capEnforcement === 'strict' &&
    isPaid(subscription.plan) &&
    !isTrialingSubscription(subscription)
  )
}

/**
 * The upgrade card for a payer over its usage limit ({@link usageLimitCard}). A member over the
 * cap their organization set, or in a workspace over its credit budget, gets copy naming who can
 * raise it. A known payer decides the
 * card without a query; otherwise the actor's current subscription decides, and a lookup that
 * fails falls back to the plan-upgrade card.
 */
export async function resolveUsageUpgradePayload(
  userId: string,
  payer?: UsageUpgradePayer,
  scope?: AttributedUsageLimitsResult['scope']
): Promise<UsageUpgradePayload> {
  if (scope === 'member') {
    return { reason: 'usage_limit', action: 'increase_limit', message: MEMBER_CAP_MESSAGE }
  }
  if (scope === 'workspace') {
    return { reason: 'usage_limit', action: 'increase_limit', message: WORKSPACE_BUDGET_MESSAGE }
  }
  if (payer) return usageLimitCard(payer)
  try {
    const current = await getHighestPrioritySubscription(userId)
    return usageLimitCard({
      billingEntity: {
        type: isOrgScopedSubscription(current, userId) ? 'organization' : 'user',
        id: current?.referenceId ?? userId,
      },
      payerSubscription: current,
    })
  } catch (error) {
    logger.warn('Failed to determine subscription plan, defaulting to upgrade_plan', {
      error: getErrorMessage(error),
    })
    return usageLimitCard(null)
  }
}

/**
 * The card for a paid payer over its limit, `increase_limit`, with copy saying who can raise it
 * when the user cannot.
 */
function paidPayerUsageUpgrade(orgScoped: boolean, enterprise: boolean): UsageUpgradePayload {
  const message = !orgScoped
    ? "You've reached your usage limit for this billing period. Please increase your usage limit from billing settings to continue."
    : enterprise
      ? "You've reached your organization's usage limit for this billing period. Only an organization admin or Sim support can raise an enterprise limit — reach out to them to continue."
      : "You've reached your organization's usage limit for this billing period. Only an organization owner or admin can raise the limit — please ask them to update it from the team billing settings."
  return { reason: 'usage_limit', action: 'increase_limit', message }
}

/**
 * The usage card for the payer admission recorded ({@link usageLimitCard}): an attributed run's
 * payer subscription, or what a direct run's decision carries.
 */
export function admittedPayerCard(
  billingAttribution: BillingAttributionSnapshot | undefined,
  accountDecision: AccountBillingDecision | undefined
): UsageUpgradePayload {
  if (billingAttribution) return usageLimitCard(billingAttribution)
  if (!accountDecision) return usageLimitCard(null)
  if (accountDecision.payerPlan === undefined) {
    // A decision minted by an older pod carries only whether its payer is on a paid plan
    // outside its trial. Remove in SIM-941.
    return accountDecision.payerBillsOverage
      ? paidPayerUsageUpgrade(accountDecision.billingEntity.type === 'organization', false)
      : usageLimitCard(null)
  }
  return usageLimitCard({
    billingEntity: accountDecision.billingEntity,
    payerSubscription: {
      plan: accountDecision.payerPlan,
      status: accountDecision.payerStatus ?? null,
      sponsorship: accountDecision.payerSponsorship
        ? { kind: accountDecision.payerSponsorship, continuedAt: null }
        : null,
    },
  })
}

/** Every card body the usage tag carries: the worker-shared card or Sim's Chat plan card. */
export type UsageUpgradeTagPayload = UsageUpgradePayload | typeof CHAT_PLAN_REQUIRED_UPGRADE

/** The assistant text that renders {@link payload} as the usage card. */
export function formatUsageUpgradeTag(payload: UsageUpgradeTagPayload): string {
  return `<usage_upgrade>${JSON.stringify(payload)}</usage_upgrade>`
}

/**
 * The message of the upgrade card an answer ends with, as a run stopped at its usage limit ends,
 * whether or not it wrote text first. An answer that only mentions the tag has none: the card must
 * be complete and last.
 */
export function usageUpgradeMessage(content: string): string | undefined {
  const [, card] = content.trimEnd().match(/<usage_upgrade>([^<]*)<\/usage_upgrade>$/) ?? []
  if (!card) return undefined
  try {
    const { message } = toRecord(JSON.parse(card))
    return typeof message === 'string' ? message : undefined
  } catch {
    return undefined
  }
}
