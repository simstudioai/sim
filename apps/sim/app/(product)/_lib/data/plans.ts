'use client'

import { useEffect } from 'react'
import { getErrorMessage } from '@sim/utils/errors'
import { SIM_SITE_URL } from '@sim/utils/site'
import type { WorkspaceHostContext } from '@/lib/api/contracts/workspaces'
import { useSession } from '@/lib/auth/client'
import {
  getUpgradeCardCta,
  type PlanTier,
  type UpgradeCardId,
} from '@/lib/billing/client/plan-view'
import { useUpgradeState } from '@/lib/billing/client/upgrade-state'
import { ANNUAL_DISCOUNT_RATE } from '@/lib/billing/constants'
import { formatMonthlyPlanPrice } from '@/lib/billing/plan-helpers'
import { type CellValue, COMPARISON_SECTIONS, PLAN_COLUMNS } from '@/lib/billing/plan-comparison'
import {
  ENTERPRISE_PLAN_CREDITS,
  ENTERPRISE_PLAN_FEATURES,
  MAX_PLAN_CREDITS,
  MAX_PLAN_FEATURES,
  PRO_PLAN_CREDITS,
  PRO_PLAN_FEATURES,
} from '@/lib/billing/plan-configs'
import { canManageWorkspaceBilling } from '@/lib/billing/workspace-permissions'
import { toast } from '@/lib/toast/sink'
import { useOrganizationBillingSummary } from '@/hooks/queries/organization-billing-summary'
import { useSubscriptionData } from '@/hooks/queries/subscription'
import { useWorkspaceHostContextQuery } from '@/hooks/queries/workspace-host'

/** The demo form, so a sales booking passes the same spam checks as every other. */
const SALES_DEMO_URL = `${SIM_SITE_URL}/demo`

export interface PlanCard {
  id: UpgradeCardId
  name: string
  segment: string
  price: string
  priceDetail?: string
  discount?: string
  credits: string
  refresh: string
  features: readonly string[]
  current: boolean
  cta: { label: string; primary: boolean; disabled: boolean; onClick: () => void }
  /** A quieter second action, such as checking out without the trial. */
  secondary: { label: string; onClick: () => void } | null
}

/**
 * The workspace whose host billing is the organization, read the way legacy Billing links to the
 * upgrade page: the organization's billing summary names it, and its host context carries the plan.
 */
export function usePlanHost(organizationId: string) {
  const summary = useOrganizationBillingSummary(organizationId)
  const workspaceId = summary.data?.data?.upgradeWorkspaceId ?? null
  const host = useWorkspaceHostContextQuery(workspaceId ?? '')
  if (summary.error)
    return {
      status: 'error' as const,
      message: getErrorMessage(summary.error, 'Failed to load billing information'),
      retry: () => void summary.refetch(),
    }
  if (summary.isPending) return { status: 'pending' as const }
  if (!workspaceId) return { status: 'none' as const }
  if (host.error)
    return {
      status: 'error' as const,
      message: getErrorMessage(host.error, 'Failed to load this organization’s plan'),
      retry: () => void host.refetch(),
    }
  if (!host.data) return { status: 'pending' as const }
  return { status: 'ready' as const, workspaceId, hostContext: host.data }
}

function cellText(value: CellValue) {
  if (value === true) return 'Included'
  if (value === false) return '—'
  if (typeof value === 'object') return 'Slack'
  return value
}

/**
 * The legacy upgrade page's plan cards, period toggle and comparison, on the organization's host
 * workspace. Checkout, plan switches and the Enterprise exit run through `useUpgradeState` unchanged.
 */
export function usePlanPicker({
  hostContext,
  workspaceId,
  onLeave,
}: {
  hostContext: WorkspaceHostContext
  workspaceId: string
  onLeave: () => void
}) {
  const { data: session } = useSession()
  const state = useUpgradeState({ hostContext, workspaceId })
  const canManageBilling = canManageWorkspaceBilling(hostContext, session?.user?.id)
  const leaving = canManageBilling && state.subscription.isEnterprise
  /** The trial is a personal checkout, so only a payer viewing their own plans can start one. */
  const personal = !hostContext.hostOrganizationId
  const viewerBilling = useSubscriptionData({ enabled: canManageBilling && personal })
  const proTrialEligible = personal && viewerBilling.data?.data?.proTrialEligible === true
  const proTrialSkippable = proTrialEligible && viewerBilling.data?.data?.proTrialSkippable === true

  useEffect(() => {
    if (leaving) onLeave()
  }, [leaving, onLeave])

  const unavailable =
    !canManageBilling || state.billedThroughMarketplace || state.billingLookupFailed
      ? {
          description: !canManageBilling
            ? 'Plans for this organization are managed by its administrators. Contact an organization admin to change its plan.'
            : state.billedThroughMarketplace
              ? 'Your subscription is billed through AWS Marketplace, so plans can’t be changed here.'
              : 'We couldn’t confirm how this organization is billed.',
          retry:
            canManageBilling && state.billingLookupFailed
              ? {
                  pending: state.isRetryingBillingLookup,
                  run: state.retryBillingLookup,
                }
              : null,
        }
      : null

  const planTier: PlanTier = state.subscription.isFree ? 'free' : state.isOnMaxTier ? 'max' : 'pro'
  const checkoutTarget = state.subscription.isOrgScoped ? 'team' : 'pro'
  /** Only a personal Pro checkout starts the trial, so only that card says so. */
  const proStartsTrial =
    getUpgradeCardCta(planTier, 'pro').intent === 'upgrade' &&
    checkoutTarget === 'pro' &&
    proTrialEligible

  function resolveCta(card: UpgradeCardId): PlanCard['cta'] {
    const cta = getUpgradeCardCta(planTier, card)
    const primary = cta.variant === 'primary'
    if (cta.intent === 'manage') {
      if (state.wantsIntervalSwitch)
        return {
          label: `Switch to ${state.isAnnual ? 'annual' : 'monthly'}`,
          primary,
          disabled: false,
          onClick: () =>
            void state
              .handleSwitchInterval(state.isAnnual ? 'year' : 'month')
              .catch((error) => toast.error(getErrorMessage(error, 'Failed to switch interval'))),
        }
      return { label: cta.label, primary, disabled: true, onClick: () => {} }
    }
    return {
      label: card === 'pro' && proStartsTrial ? 'Start free trial' : cta.label,
      primary,
      disabled: false,
      onClick: () => {
        if (cta.intent === 'sales') {
          window.open(SALES_DEMO_URL, '_blank', 'noopener,noreferrer')
          return
        }
        if (cta.intent === 'downgrade') {
          void state.onUpgradeToOtherTier()
          return
        }
        if (card === 'max') {
          if (state.subscription.isPaid) void state.upgradeOrSwitchToMax()
          else void state.doUpgrade(checkoutTarget, state.maxTier.credits)
          return
        }
        void state.doUpgrade(checkoutTarget, state.proTier.credits)
      },
    }
  }

  const discount = state.isAnnual ? `${Math.round(ANNUAL_DISCOUNT_RATE * 100)}% off` : undefined
  const proPrice = formatMonthlyPlanPrice(state.proTier.dollars, state.isAnnual)
  const maxPrice = formatMonthlyPlanPrice(state.maxTier.dollars, state.isAnnual)
  const priceDetail = state.isAnnual
    ? 'per user/month, billed annually'
    : 'per user/month, billed monthly'

  const plans: PlanCard[] = [
    {
      id: 'pro',
      name: 'Pro',
      segment: 'For growing teams',
      price: proPrice,
      priceDetail,
      discount,
      ...PRO_PLAN_CREDITS,
      features: PRO_PLAN_FEATURES,
      current: state.isOnPro,
      cta: resolveCta('pro'),
      /** A prepaid card Stripe refused for the trial can still pay for the plan outright. */
      secondary:
        proStartsTrial && proTrialSkippable
          ? {
              label: 'Subscribe without trial',
              onClick: () =>
                void state.doUpgrade('pro', state.proTier.credits, { skipTrial: true }),
            }
          : null,
    },
    {
      id: 'max',
      name: 'Max',
      segment: 'For scaling businesses',
      price: maxPrice,
      priceDetail,
      discount,
      ...MAX_PLAN_CREDITS,
      features: MAX_PLAN_FEATURES,
      current: state.isOnMax,
      cta: resolveCta('max'),
      secondary: null,
    },
    {
      id: 'enterprise',
      name: 'Enterprise',
      segment: 'For large organizations',
      price: 'Custom',
      ...ENTERPRISE_PLAN_CREDITS,
      features: ENTERPRISE_PLAN_FEATURES,
      current: false,
      cta: resolveCta('enterprise'),
      secondary: null,
    },
  ]

  const prices: Record<string, string> = { Pro: proPrice, Max: maxPrice }
  const comparison = {
    plans: PLAN_COLUMNS.map((column) => ({
      key: column.name.toLowerCase(),
      label: `${column.name} ${column.staticPrice ?? prices[column.name]}`,
    })),
    sections: COMPARISON_SECTIONS.map((section) => ({
      title: section.title,
      rows: section.rows.map((row) => ({
        id: row.label,
        label: row.label,
        values: Object.fromEntries(
          PLAN_COLUMNS.map((column, index) => [
            column.name.toLowerCase(),
            cellText(row.values[index]),
          ])
        ),
      })),
    })),
  }

  return {
    hidden: leaving,
    unavailable,
    showPlans: state.showUpgradePlans,
    annual: state.isAnnual,
    setAnnual: state.setIsAnnual,
    plans,
    comparison,
  }
}
