'use client'

import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, Chip, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { SIM_SITE_URL } from '@sim/utils/site'
import { useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { PAGE_HEADER_BAR } from '@/components/page-header-bar'
import { useSession } from '@/lib/auth/client'
import {
  getUpgradeCardCta,
  type PlanCardCta,
  type PlanTier,
  type UpgradeCardId,
} from '@/lib/billing/client'
import { ANNUAL_DISCOUNT_RATE } from '@/lib/billing/constants'
import { formatMonthlyPlanPrice } from '@/lib/billing/plan-helpers'
import { DEFAULT_UPGRADE_HEADER, UPGRADE_REASON_COPY } from '@/lib/billing/upgrade-reasons'
import { canManageWorkspaceBilling } from '@/lib/billing/workspace-permissions'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import {
  BillingPeriodToggle,
  ComparisonTable,
  UpgradePlanCard,
} from '@/app/workspace/[workspaceId]/upgrade/components'
import { useUpgradeState } from '@/app/workspace/[workspaceId]/upgrade/hooks'
import {
  ENTERPRISE_PLAN_CREDITS,
  ENTERPRISE_PLAN_FEATURES,
  MAX_PLAN_CREDITS,
  MAX_PLAN_FEATURES,
  PRO_PLAN_CREDITS,
  PRO_PLAN_FEATURES,
} from '@/app/workspace/[workspaceId]/upgrade/plan-configs'
import {
  upgradeReasonParam,
  upgradeUrlKeys,
} from '@/app/workspace/[workspaceId]/upgrade/search-params'
import { useSubscriptionData } from '@/hooks/queries/subscription'
import { useFullscreenOriginStore } from '@/stores/fullscreen-origin/store'

/** The demo form, so a sales booking passes the same spam checks as every other. */
const SALES_DEMO_URL = `${SIM_SITE_URL}/demo`

/**
 * Props for {@link Upgrade}.
 */
export interface UpgradeProps {
  workspaceId: string
}

/**
 * Full-screen Upgrade page. Renders the plan cards and the billing-period
 * toggle on top of the derived state from {@link useUpgradeState}. Plan and
 * billing management (payment method, cancellation, invoices) lives on the
 * Billing settings page.
 */
export function Upgrade({ workspaceId }: UpgradeProps) {
  const router = useRouter()
  const { data: session } = useSession()
  const hostContext = useWorkspaceHostContext()
  const state = useUpgradeState({ hostContext, workspaceId })
  const origin = useFullscreenOriginStore((s) => s.origin)
  const [reason] = useQueryState(upgradeReasonParam.key, {
    ...upgradeReasonParam.parser,
    ...upgradeUrlKeys,
  })
  const [showAllFeatures, setShowAllFeatures] = useState(false)
  const header = reason ? UPGRADE_REASON_COPY[reason].header : DEFAULT_UPGRADE_HEADER
  const canManageBilling = canManageWorkspaceBilling(hostContext, session?.user?.id)
  // The trial is a personal checkout, so only a payer viewing their own workspace can start one.
  const isPersonalWorkspace = !hostContext.hostOrganizationId
  const { data: viewerBilling } = useSubscriptionData({
    enabled: canManageBilling && isPersonalWorkspace,
  })
  const proTrialEligible = isPersonalWorkspace && viewerBilling?.data?.proTrialEligible === true
  const proTrialSkippable = viewerBilling?.data?.proTrialSkippable === true

  const handleBack = useCallback(() => {
    router.replace(origin ?? `/workspace/${workspaceId}`)
  }, [origin, router, workspaceId])

  // Enterprise manages billing out-of-band, so there is no plan to pick here.
  // The self-hosted and billing-disabled cases are build constants, not reactive
  // state — page.tsx resolves those before this ever mounts.
  useEffect(() => {
    if (canManageBilling && !state.isLoading && state.subscription.isEnterprise) {
      router.replace(`/workspace/${workspaceId}`)
    }
  }, [canManageBilling, state.isLoading, state.subscription.isEnterprise, router, workspaceId])

  if (state.isLoading || (canManageBilling && state.subscription.isEnterprise)) {
    return null
  }

  if (!canManageBilling || state.billedThroughMarketplace || state.billingLookupFailed) {
    const description = !canManageBilling
      ? hostContext.hostOrganizationId
        ? `Plans for ${hostContext.workspace.name} are managed by its organization administrators. Contact an organization admin to change this workspace’s plan.`
        : `Only the owner of ${hostContext.workspace.name} can change this workspace’s plan.`
      : state.billedThroughMarketplace
        ? 'Your subscription is billed through AWS Marketplace, so plans can’t be changed here.'
        : 'We couldn’t confirm how this workspace is billed.'
    const canRetryLookup = canManageBilling && state.billingLookupFailed

    return (
      <div className='flex h-full flex-col bg-[var(--bg)]'>
        <div className={PAGE_HEADER_BAR}>
          <Chip leftIcon={ArrowLeft} onClick={handleBack}>
            Back
          </Chip>
        </div>
        <div className='flex min-h-0 flex-1 items-center justify-center px-6'>
          <div className='flex max-w-md flex-col items-center gap-3 text-center'>
            <h1 className='text-[var(--text-body)] text-lg'>Workspace plans unavailable</h1>
            <p className='text-[var(--text-muted)] text-sm'>{description}</p>
            {canRetryLookup && (
              <Chip
                variant='border'
                disabled={state.isRetryingBillingLookup}
                onClick={state.retryBillingLookup}
              >
                {state.isRetryingBillingLookup ? 'Retrying…' : 'Try again'}
              </Chip>
            )}
          </div>
        </div>
      </div>
    )
  }

  // Enterprise is redirected above, so the current plan is only ever free/pro/max here.
  const planTier: PlanTier = state.subscription.isFree ? 'free' : state.isOnMaxTier ? 'max' : 'pro'
  const checkoutTarget = state.subscription.isOrgScoped ? 'team' : 'pro'

  /**
   * Resolve a card's CTA from the canonical matrix, then bind it to the matching
   * handler. A same-tier "Manage plan" card flips to an interval switch when the
   * billing-period toggle differs from the active subscription interval.
   */
  const resolveCta = (
    card: UpgradeCardId
  ): PlanCardCta & { onClick: () => void; disabled?: boolean; startsTrial?: boolean } => {
    const cta = getUpgradeCardCta(planTier, card)

    if (cta.intent === 'manage') {
      // Same-tier card. A billing-period toggle mismatch turns it into an
      // interval switch; otherwise it's a non-actionable "Current Plan" marker
      // (plan management lives on the Billing settings page).
      if (state.wantsIntervalSwitch) {
        return {
          ...cta,
          label: `Switch to ${state.isAnnual ? 'Annual' : 'Monthly'}`,
          onClick: () =>
            state
              .handleSwitchInterval(state.isAnnual ? 'year' : 'month')
              .catch((e) => toast.error(getErrorMessage(e, 'Failed to switch interval'))),
        }
      }
      return { ...cta, onClick: () => {}, disabled: true }
    }

    const onClick = (): void => {
      switch (cta.intent) {
        case 'sales':
          window.open(SALES_DEMO_URL, '_blank', 'noopener,noreferrer')
          return
        case 'downgrade':
          void state.onUpgradeToOtherTier()
          return
        case 'upgrade':
          if (card === 'max') {
            if (state.subscription.isPaid) void state.upgradeOrSwitchToMax()
            else state.doUpgrade(checkoutTarget, state.maxTier.credits)
          } else {
            state.doUpgrade(checkoutTarget, state.proTier.credits)
          }
      }
    }

    // Only a personal Pro checkout starts the trial, so only that card says so.
    const startsTrial =
      card === 'pro' && cta.intent === 'upgrade' && checkoutTarget === 'pro' && proTrialEligible
    return { ...cta, ...(startsTrial ? { label: 'Start free trial', startsTrial } : {}), onClick }
  }

  const proCta = resolveCta('pro')
  const proSecondaryAction =
    proCta.startsTrial && proTrialSkippable
      ? {
          label: 'Subscribe without trial',
          onClick: () => {
            void state.doUpgrade('pro', state.proTier.credits, { skipTrial: true })
          },
        }
      : undefined
  const maxCta = resolveCta('max')
  const enterpriseCta = resolveCta('enterprise')

  // Comparison-table CTAs reuse the card CTAs verbatim so both stay in sync.
  // Free has no card and intentionally renders no button.
  const comparisonCtas = { Pro: proCta, Max: maxCta, Enterprise: enterpriseCta }

  const proBanner = state.isOnPro ? 'Your plan' : undefined
  const maxBanner = state.isOnMax ? 'Your plan' : undefined

  const discountPct = Math.round(ANNUAL_DISCOUNT_RATE * 100)
  const proPrice = formatMonthlyPlanPrice(state.proTier.dollars, state.isAnnual)
  const maxPrice = formatMonthlyPlanPrice(state.maxTier.dollars, state.isAnnual)
  const priceSubtext = state.isAnnual
    ? 'per user/month, billed annually'
    : 'per user/month, billed monthly'

  return (
    <div className='flex h-full flex-col bg-[var(--bg)]'>
      <div className={PAGE_HEADER_BAR}>
        <Chip leftIcon={ArrowLeft} onClick={handleBack}>
          Back
        </Chip>
      </div>

      <div className='min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]'>
        <div className='mx-auto flex w-full max-w-[960px] flex-col gap-7 pt-6 pb-3'>
          <div className='flex flex-col items-center gap-4'>
            <h1 className='text-balance text-center font-season text-[30px] text-[var(--text-primary)]'>
              {header}
            </h1>
            {state.showUpgradePlans && (
              <BillingPeriodToggle isAnnual={state.isAnnual} onChange={state.setIsAnnual} />
            )}
          </div>

          {state.showUpgradePlans && (
            <>
              <div className='grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3'>
                <UpgradePlanCard
                  name='Pro'
                  price={proPrice}
                  discountLabel={state.isAnnual ? `${discountPct}% off` : undefined}
                  priceSubtext={priceSubtext}
                  segmentLabel='For growing teams'
                  credits={PRO_PLAN_CREDITS.credits}
                  refresh={PRO_PLAN_CREDITS.refresh}
                  features={PRO_PLAN_FEATURES}
                  buttonText={proCta.label}
                  onButtonClick={proCta.onClick}
                  buttonDisabled={proCta.disabled}
                  secondaryAction={proSecondaryAction}
                  highlighted={proCta.variant === 'primary'}
                  bannerText={proBanner}
                />

                <UpgradePlanCard
                  name='Max'
                  price={maxPrice}
                  discountLabel={state.isAnnual ? `${discountPct}% off` : undefined}
                  priceSubtext={priceSubtext}
                  segmentLabel='For scaling businesses'
                  credits={MAX_PLAN_CREDITS.credits}
                  refresh={MAX_PLAN_CREDITS.refresh}
                  features={MAX_PLAN_FEATURES}
                  buttonText={maxCta.label}
                  onButtonClick={maxCta.onClick}
                  buttonDisabled={maxCta.disabled}
                  highlighted={maxCta.variant === 'primary'}
                  bannerText={maxBanner}
                />

                <UpgradePlanCard
                  name='Enterprise'
                  price='Custom'
                  segmentLabel='For large organizations'
                  credits={ENTERPRISE_PLAN_CREDITS.credits}
                  refresh={ENTERPRISE_PLAN_CREDITS.refresh}
                  features={ENTERPRISE_PLAN_FEATURES}
                  buttonText={enterpriseCta.label}
                  onButtonClick={enterpriseCta.onClick}
                  buttonDisabled={enterpriseCta.disabled}
                  highlighted={enterpriseCta.variant === 'primary'}
                />
              </div>

              {/* Show / Hide all features */}
              <div className='flex flex-col items-center gap-6'>
                <Chip
                  onClick={() => setShowAllFeatures((prev) => !prev)}
                  aria-expanded={showAllFeatures}
                >
                  {showAllFeatures ? 'Hide all features' : 'Show all features'}
                </Chip>

                {showAllFeatures && (
                  <ComparisonTable
                    proPrice={proPrice}
                    maxPrice={maxPrice}
                    isAnnual={state.isAnnual}
                    onIsAnnualChange={state.setIsAnnual}
                    ctas={comparisonCtas}
                  />
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
