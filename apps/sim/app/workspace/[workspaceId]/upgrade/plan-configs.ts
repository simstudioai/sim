import { formatCount } from '@sim/utils/formatting'
import { DEFAULT_BILLING_CONCURRENCY_LIMITS } from '@/lib/billing/concurrency-defaults'

/**
 * Config for a plan's top-level credit stats.
 * When `credits` is omitted the credits/refresh block is not rendered.
 */
export interface PlanCredits {
  /** Formatted credits string, e.g. `"6,000 credits/mo"`. */
  credits: string
  /** Formatted weekly-refresh string, e.g. `"+2,000/week refresh"`. */
  refresh: string
}

export const PRO_PLAN_CREDITS: PlanCredits = {
  credits: '6,000 credits/mo',
  refresh: '+2,000/week refresh',
}

export const MAX_PLAN_CREDITS: PlanCredits = {
  credits: '25,000 credits/mo',
  refresh: '+4,000/week refresh',
}

export const ENTERPRISE_PLAN_CREDITS: PlanCredits = {
  credits: 'Custom',
  refresh: 'Custom',
}

export const PRO_PLAN_FEATURES: readonly string[] = [
  'Chat with Sim',
  'Sim-hosted models & tools',
  `${formatCount(DEFAULT_BILLING_CONCURRENCY_LIMITS.pro)} concurrent executions`,
  'Invite teammates',
  'Higher rate limits',
  'Extended run timeouts',
  'More storage & tables',
]

export const MAX_PLAN_FEATURES: readonly string[] = [
  'Chat with Sim',
  'Sim-hosted models & tools',
  `${formatCount(DEFAULT_BILLING_CONCURRENCY_LIMITS.team)} concurrent executions`,
  'Invite teammates',
  'Sim Mailer, KB Live Sync & Sandboxes',
  'Highest rate limits',
  'Expanded storage & tables',
]

export const ENTERPRISE_PLAN_FEATURES: readonly string[] = [
  `${formatCount(DEFAULT_BILLING_CONCURRENCY_LIMITS.enterprise)} concurrent executions, customizable`,
  'Custom limits & infrastructure',
  'SSO & SOC2 compliance',
  'Access control & self-hosting',
  'Dedicated support',
]
