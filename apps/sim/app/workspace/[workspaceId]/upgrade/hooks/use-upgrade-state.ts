'use client'
import { useCallback, useEffect, useState } from 'react'
import { toast } from '@sim/emcn'
import { useQueryClient } from '@tanstack/react-query'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import { billingSwitchPlanContract } from '@/lib/api/contracts/subscription'
import type { WorkspaceHostContext } from '@/lib/api/contracts/workspaces'
import { useSubscriptionUpgrade } from '@/lib/billing/client/upgrade'
import { CREDIT_TIERS } from '@/lib/billing/constants'
import { getPlanTierCredits, isEnterprise, isFree, isPro, isTeam } from '@/lib/billing/plan-helpers'
import { useAwsMarketplaceBilling } from '@/hooks/queries/aws-marketplace'
import { invalidateWorkspaceUsage } from '@/hooks/queries/utils/invalidate-usage'
import { subscriptionKeys } from '@/hooks/queries/utils/subscription-keys'
import { workspaceHostKeys } from '@/hooks/queries/workspace-host'

const PRO_TIER = CREDIT_TIERS[0]
const MAX_TIER = CREDIT_TIERS[1]

type TargetPlan = 'pro' | 'team'

interface UseUpgradeStateOptions {
  hostContext: WorkspaceHostContext
  workspaceId: string
}

export interface UpgradeState {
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
  /** How this workspace is billed could not be read, so plans stay hidden until a retry succeeds. */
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
 * Plan-selection state hook for the Upgrade page. Surfaces only what the plan
 * cards and billing-period toggle need: the resolved tier, upgrade/downgrade/
 * interval-switch handlers, and whether to show the upgrade plans at all.
 *
 * Plan and billing management (payment method, cancellation, invoices, usage
 * limits) lives on the Billing settings page, not here.
 */
export function useUpgradeState({
  hostContext,
  workspaceId,
}: UseUpgradeStateOptions): UpgradeState {
  const { handleUpgrade } = useSubscriptionUpgrade()
  const queryClient = useQueryClient()
  const { ownerBilling } = hostContext
  const marketplace = useAwsMarketplaceBilling(hostContext.hostOrganizationId ?? null)
  const [isAnnual, setIsAnnual] = useState(
    !ownerBilling.isPaid || ownerBilling.billingInterval === 'year'
  )

  const subscription = {
    isFree: isFree(ownerBilling.plan),
    isPro: isPro(ownerBilling.plan),
    isTeam: isTeam(ownerBilling.plan),
    isEnterprise: isEnterprise(ownerBilling.plan),
    isPaid: ownerBilling.isPaid,
    isOrgScoped: Boolean(hostContext.hostOrganizationId),
    plan: ownerBilling.plan,
    status: ownerBilling.status ?? 'inactive',
  }

  const isLegacyPlan = subscription.plan === 'pro' || subscription.plan === 'team'

  /**
   * Keeps the toggle aligned when the host context refreshes after a plan change.
   */
  useEffect(() => {
    if (subscription.isPaid) {
      setIsAnnual(ownerBilling.billingInterval === 'year')
    }
  }, [ownerBilling.billingInterval, subscription.isPaid])

  /**
   * A non-redirect plan switch settles server-side immediately, so every read that
   * describes the plan has to be refetched — the host context the page renders from,
   * the subscription/usage reads the billing surfaces share, the proration invoice the
   * switch just produced, and the workspace credit availability that drives the credits
   * chip and the run gate.
   */
  const refreshBillingState = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: workspaceHostKeys.detail(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: subscriptionKeys.users() }),
        queryClient.invalidateQueries({ queryKey: subscriptionKeys.usage() }),
        queryClient.invalidateQueries({ queryKey: subscriptionKeys.invoicesAll() }),
        invalidateWorkspaceUsage(queryClient),
      ]),
    [queryClient, workspaceId]
  )

  const doUpgrade = useCallback(
    async (targetPlan: TargetPlan, creditTier: number, options?: { skipTrial?: boolean }) => {
      try {
        await handleUpgrade(targetPlan, {
          creditTier,
          annual: isAnnual,
          skipTrial: options?.skipTrial,
          ...(hostContext.hostOrganizationId
            ? { organizationId: hostContext.hostOrganizationId }
            : {}),
        })
      } catch (error) {
        toast.error("Couldn't upgrade", {
          description: getUserFacingErrorMessage(error, ''),
        })
      }
    },
    [handleUpgrade, hostContext.hostOrganizationId, isAnnual]
  )

  const currentInterval = ownerBilling.billingInterval

  const handleSwitchInterval = useCallback(
    async (interval: 'month' | 'year') => {
      if (isLegacyPlan) {
        throw new Error('Interval switching is not available on legacy plans. Upgrade first.')
      }
      await requestJson(billingSwitchPlanContract, {
        body: { targetPlanName: subscription.plan, interval, workspaceId },
      })
      await refreshBillingState()
    },
    [isLegacyPlan, refreshBillingState, subscription.plan, workspaceId]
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
          workspaceId,
        },
      })
      await refreshBillingState()
    } catch (e) {
      toast.error("Couldn't upgrade", { description: getUserFacingErrorMessage(e, '') })
    }
  }, [subscription.isTeam, isAnnual, refreshBillingState, workspaceId])

  const onUpgradeToOtherTier = useCallback(async () => {
    const onMax =
      getPlanTierCredits(subscription.plan) === MAX_TIER.credits || subscription.plan === 'team'
    const targetTier = onMax ? PRO_TIER : MAX_TIER
    const planType = subscription.isTeam ? 'team' : 'pro'
    const targetPlanName = `${planType}_${targetTier.credits}`
    try {
      await requestJson(billingSwitchPlanContract, {
        body: { targetPlanName, workspaceId },
      })
      await refreshBillingState()
    } catch (e) {
      toast.error("Couldn't switch plan", {
        description: getUserFacingErrorMessage(e, ''),
      })
    }
  }, [subscription.plan, subscription.isTeam, refreshBillingState, workspaceId])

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
