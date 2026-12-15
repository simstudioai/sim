'use client'
import { useCallback, useEffect, useState } from 'react'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import { billingSwitchPlanContract } from '@/lib/api/contracts/subscription'
import { useSubscriptionUpgrade } from '@/lib/billing/client/upgrade'
import { CREDIT_TIERS } from '@/lib/billing/constants'
import { getPlanTierCredits, isEnterprise, isFree, isPro, isTeam } from '@/lib/billing/plan-helpers'
import { toast } from '@/lib/toast/sink'
import { useAwsMarketplaceBilling } from '@/hooks/queries/aws-marketplace'
import { invalidateWorkspaceUsage } from '@/hooks/queries/utils/invalidate-usage'
import { organizationKeys } from '@/hooks/queries/utils/organization-keys'
import { subscriptionKeys } from '@/hooks/queries/utils/subscription-keys'
import { workspaceHostKeys } from '@/hooks/queries/workspace-host'

const PRO_TIER = CREDIT_TIERS[0]
const MAX_TIER = CREDIT_TIERS[1]

type TargetPlan = 'pro' | 'team'

/** The organization's current plan, as its billing summary reads it. */
export interface PlanBilling {
  plan: string
  status: string | null
  isPaid: boolean
  billingInterval: 'month' | 'year'
}

interface UseUpgradeStateOptions {
  organizationId: string
  /** A personal organization's plan is its owner's own, checked out without the organization. */
  personal: boolean
  billing: PlanBilling
}

interface UpgradeState {
  isLoading: boolean
  isAnnual: boolean
  setIsAnnual: (v: boolean) => void
  subscription: {
    isFree: boolean
    isPro: boolean
    isTeam: boolean
    isEnterprise: boolean
    isPaid: boolean
    isOrgScoped: boolean
    plan: string
    status: string
  }
  showUpgradePlans: boolean
  billedThroughMarketplace: boolean
  /** How this organization is billed could not be read, so plans stay hidden until a retry. */
  billingLookupFailed: boolean
  isRetryingBillingLookup: boolean
  retryBillingLookup: () => void
  proTier: { credits: number; dollars: number; name: string }
  maxTier: { credits: number; dollars: number; name: string }
  isOnPro: boolean
  isOnMax: boolean
  isOnMaxTier: boolean
  wantsIntervalSwitch: boolean
  doUpgrade: (
    targetPlan: 'pro' | 'team',
    creditTier: number,
    options?: { skipTrial?: boolean }
  ) => Promise<void>
  handleSwitchInterval: (interval: 'month' | 'year') => Promise<void>
  upgradeOrSwitchToMax: () => Promise<void>
  onUpgradeToOtherTier: () => Promise<void>
}

/**
 * Plan-selection state for an organization's plans page. Surfaces only what the plan cards and
 * billing-period toggle need: the resolved tier, upgrade/downgrade/interval-switch handlers, and
 * whether to show the upgrade plans at all.
 *
 * Plan and billing management (payment method, cancellation, invoices, usage limits) lives on the
 * organization's Subscription settings, not here.
 */
export function useUpgradeState({
  organizationId,
  personal,
  billing,
}: UseUpgradeStateOptions): UpgradeState {
  const { handleUpgrade } = useSubscriptionUpgrade()
  const queryClient = useQueryClient()
  /** A personal plan bought on AWS Marketplace is licensed to the owner's account. */
  const marketplace = useAwsMarketplaceBilling(personal ? null : organizationId)
  const [isAnnual, setIsAnnual] = useState(!billing.isPaid || billing.billingInterval === 'year')

  const subscription = {
    isFree: isFree(billing.plan),
    isPro: isPro(billing.plan),
    isTeam: isTeam(billing.plan),
    isEnterprise: isEnterprise(billing.plan),
    isPaid: billing.isPaid,
    isOrgScoped: !personal,
    plan: billing.plan,
    status: billing.status ?? 'inactive',
  }

  const isLegacyPlan = subscription.plan === 'pro' || subscription.plan === 'team'

  /**
   * Keeps the toggle aligned when the billing summary refreshes after a plan change.
   */
  useEffect(() => {
    if (subscription.isPaid) {
      setIsAnnual(billing.billingInterval === 'year')
    }
  }, [billing.billingInterval, subscription.isPaid])

  /**
   * A non-redirect plan switch settles server-side immediately, so every read that describes the
   * plan has to be refetched — the billing summary the page renders from, the host context of
   * every workspace it pays for, the subscription/usage reads the billing surfaces share, the
   * proration invoice the switch just produced, and the workspace credit availability that drives
   * the credits chip and the run gate.
   */
  const refreshBillingState = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: organizationKeys.billingSummary(organizationId),
        }),
        queryClient.invalidateQueries({ queryKey: workspaceHostKeys.all }),
        queryClient.invalidateQueries({ queryKey: subscriptionKeys.users() }),
        queryClient.invalidateQueries({ queryKey: subscriptionKeys.usage() }),
        queryClient.invalidateQueries({ queryKey: subscriptionKeys.invoicesAll() }),
        invalidateWorkspaceUsage(queryClient),
      ]),
    [queryClient, organizationId]
  )

  const doUpgrade = useCallback(
    async (targetPlan: TargetPlan, creditTier: number, options?: { skipTrial?: boolean }) => {
      try {
        await handleUpgrade(targetPlan, {
          creditTier,
          annual: isAnnual,
          skipTrial: options?.skipTrial,
          ...(personal ? {} : { organizationId }),
        })
      } catch (error) {
        toast.error(getErrorMessage(error, 'Unknown error occurred'))
      }
    },
    [handleUpgrade, personal, organizationId, isAnnual]
  )

  const currentInterval = billing.billingInterval

  const handleSwitchInterval = useCallback(
    async (interval: 'month' | 'year') => {
      if (isLegacyPlan) {
        throw new Error(
          'Interval switching is not available on legacy plans. Please upgrade first.'
        )
      }
      await requestJson(billingSwitchPlanContract, {
        body: { targetPlanName: subscription.plan, interval, organizationId },
      })
      await refreshBillingState()
    },
    [isLegacyPlan, refreshBillingState, subscription.plan, organizationId]
  )

  const currentCredits = getPlanTierCredits(subscription.plan)
  const hasPaidPlan = isPro(subscription.plan) || isTeam(subscription.plan)
  const isLegacyTeam = subscription.plan === 'team'
  const isOnKnownTier = currentCredits === PRO_TIER.credits || currentCredits === MAX_TIER.credits
  const isOnProTier =
    hasPaidPlan &&
    !isLegacyTeam &&
    (currentCredits === PRO_TIER.credits || (!isOnKnownTier && !subscription.isTeam))
  const isOnMaxTier =
    hasPaidPlan &&
    (currentCredits === MAX_TIER.credits || isLegacyTeam || (!isOnKnownTier && subscription.isTeam))
  const wantsIntervalSwitch =
    hasPaidPlan && !isLegacyPlan && isAnnual !== (currentInterval === 'year')
  const isOnPro = isOnProTier && !wantsIntervalSwitch
  const isOnMax = isOnMaxTier && !wantsIntervalSwitch

  const upgradeOrSwitchToMax = useCallback(async () => {
    const planType = subscription.isTeam ? 'team' : 'pro'
    try {
      await requestJson(billingSwitchPlanContract, {
        body: {
          targetPlanName: `${planType}_${MAX_TIER.credits}`,
          interval: isAnnual ? 'year' : 'month',
          organizationId,
        },
      })
      await refreshBillingState()
    } catch (e) {
      toast.error(getErrorMessage(e, 'Failed to upgrade'))
    }
  }, [subscription.isTeam, isAnnual, refreshBillingState, organizationId])

  const onUpgradeToOtherTier = useCallback(async () => {
    const onMax =
      getPlanTierCredits(subscription.plan) === MAX_TIER.credits || subscription.plan === 'team'
    const targetTier = onMax ? PRO_TIER : MAX_TIER
    const planType = subscription.isTeam ? 'team' : 'pro'
    const targetPlanName = `${planType}_${targetTier.credits}`
    try {
      await requestJson(billingSwitchPlanContract, {
        body: { targetPlanName, organizationId },
      })
      await refreshBillingState()
    } catch (e) {
      toast.error(getErrorMessage(e, 'Failed to switch plan'))
    }
  }, [subscription.plan, subscription.isTeam, refreshBillingState, organizationId])

  return {
    isLoading: false,
    isAnnual,
    setIsAnnual,
    subscription,
    showUpgradePlans:
      !subscription.isEnterprise && marketplace.isResolved && !marketplace.billedThroughMarketplace,
    billedThroughMarketplace: marketplace.billedThroughMarketplace,
    billingLookupFailed: !marketplace.isResolved && marketplace.isError,
    isRetryingBillingLookup: marketplace.isRetrying,
    retryBillingLookup: marketplace.retry,
    proTier: PRO_TIER,
    maxTier: MAX_TIER,
    isOnPro,
    isOnMax,
    isOnMaxTier,
    wantsIntervalSwitch,
    doUpgrade,
    handleSwitchInterval,
    upgradeOrSwitchToMax,
    onUpgradeToOtherTier,
  }
}
