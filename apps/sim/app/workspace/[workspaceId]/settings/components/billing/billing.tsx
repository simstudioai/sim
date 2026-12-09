'use client'
import {
  ArrowRight,
  Badge,
  Chip,
  ChipLink,
  Credit,
  chipVariants,
  cn,
  Label,
  OverflowText,
  Skeleton,
  Switch,
  Tooltip,
  toast,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole } from '@sim/platform-authz/predicates'
import { getErrorMessage } from '@sim/utils/errors'
import { formatDate } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { useSession, useSubscription } from '@/lib/auth/client'
import { ON_DEMAND_UNLIMITED } from '@/lib/billing/constants'
import { formatCreditCost } from '@/lib/billing/credits/conversion'
import {
  getCoveredUsage,
  getIsOnDemandActive,
  getOnDemandOffLimit,
  isOnDemandOffDisabled,
} from '@/lib/billing/on-demand'
import {
  formatMonthlyPlanPrice,
  getDisplayPlanName,
  getPlanTierDollars,
  isEnterprise,
  isFree,
  isPaid,
  isPro,
  isTeam,
} from '@/lib/billing/plan-helpers'
import {
  getEffectiveSeats,
  getSubscriptionWeeklyRefreshDollars,
  hasPaidSubscriptionStatus,
  hasUsableSubscriptionAccess,
  isTrialingSubscription,
} from '@/lib/billing/subscriptions/utils'
import { buildUpgradeHref } from '@/lib/billing/upgrade-reasons'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { AwsMarketplaceSubscriptionSection } from '@/app/workspace/[workspaceId]/settings/components/billing/components/aws-marketplace-subscription-section/aws-marketplace-subscription-section'
import { CreditUsageSection } from '@/app/workspace/[workspaceId]/settings/components/billing/components/credit-usage-section/credit-usage-section'
import { EnterprisePaymentMethodRow } from '@/app/workspace/[workspaceId]/settings/components/billing/components/enterprise-payment-method-row/enterprise-payment-method-row'
import { EnterpriseSeatsSection } from '@/app/workspace/[workspaceId]/settings/components/billing/components/enterprise-seats-section/enterprise-seats-section'
import {
  SponsoredBadge,
  SponsoredExplorePlansChip,
  SponsorshipEndingCallout,
  SponsorshipModals,
  SponsorshipSubscriptionRows,
  sponsoredPriceText,
  useSponsorshipActions,
} from '@/app/workspace/[workspaceId]/settings/components/billing/components/sponsorship/sponsorship'
import { UsageLimitField } from '@/app/workspace/[workspaceId]/settings/components/billing/components/usage-limit-field/usage-limit-field'
import { getSubscriptionPermissions } from '@/app/workspace/[workspaceId]/settings/components/billing/subscription-permissions'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { RESOURCE_ROW_ARROW_CLASSES } from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useAwsMarketplaceBilling } from '@/hooks/queries/aws-marketplace'
import {
  useBillingUsageNotifications,
  useUpdateGeneralSetting,
} from '@/hooks/queries/general-settings'
import { useUpdateOrganizationUsageLimit } from '@/hooks/queries/organization'
import { useOrganizationBillingSummary } from '@/hooks/queries/organization-billing-summary'
import { useOrganizationSponsorship } from '@/hooks/queries/organization-sponsorship'
import {
  useEndProTrial,
  useInvoices,
  useOpenBillingPortal,
  useSubscriptionData,
  useUpdateUsageLimit,
} from '@/hooks/queries/subscription'

const logger = createLogger('Billing')

type InvoiceStatusBadge = {
  variant: 'green' | 'amber' | 'red' | 'gray'
  label: string
}

const INVOICE_STATUS_BADGES: Record<string, InvoiceStatusBadge> = {
  paid: { variant: 'green', label: 'Paid' },
  open: { variant: 'amber', label: 'Open' },
  uncollectible: { variant: 'red', label: 'Uncollectible' },
  void: { variant: 'gray', label: 'Void' },
}

function getPeriodEndLabel(isCancelledAtPeriodEnd: boolean, isTrialing: boolean): string {
  if (isCancelledAtPeriodEnd) return 'Access until'
  if (isTrialing) return 'Free trial ends'
  return 'Next billing date'
}

/** Resolve a Stripe invoice status to its badge presentation. */
function getInvoiceStatusBadge(status: string | null): InvoiceStatusBadge {
  return (
    INVOICE_STATUS_BADGES[status ?? ''] ?? {
      variant: 'gray',
      label: status ?? 'Unknown',
    }
  )
}

/** Cached currency formatters, keyed by upper-cased ISO currency code. */
const invoiceAmountFormatters = new Map<string, Intl.NumberFormat>()

/** Resolve (and memoize) an `Intl.NumberFormat` for a currency code. */
function getInvoiceAmountFormatter(currency: string): Intl.NumberFormat {
  const code = currency.toUpperCase()
  let formatter = invoiceAmountFormatters.get(code)
  if (!formatter) {
    formatter = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: code,
    })
    invoiceAmountFormatters.set(code, formatter)
  }
  return formatter
}

/** Format a minor-unit (e.g. cents) amount as a localized currency string. */
function formatInvoiceAmount(amountMinor: number, currency: string): string {
  return getInvoiceAmountFormatter(currency).format(amountMinor / 100)
}

interface BillingProps {
  scope: 'account' | 'organization'
  organizationId?: string
  creditUsageHref?: string
}

export function Billing({ scope, organizationId, creditUsageHref }: BillingProps) {
  const router = useRouter()
  const isOrganizationScope = scope === 'organization'

  const {
    data: subscriptionData,
    error: subscriptionError,
    isFetchedAfterMount: isSubscriptionFetchedAfterMount,
    isFetching: isSubscriptionFetching,
    isLoading: isSubscriptionLoading,
    refetch: refetchSubscription,
  } = useSubscriptionData({
    includeOrg: false,
    enabled: !isOrganizationScope,
  })
  const billingOrganizationId = isOrganizationScope ? (organizationId ?? null) : null
  const marketplaceBilling = useAwsMarketplaceBilling(billingOrganizationId)
  const { billedThroughMarketplace } = marketplaceBilling

  const {
    data: organizationBillingData,
    error: organizationBillingError,
    isFetchedAfterMount: isOrganizationBillingFetchedAfterMount,
    isFetching: isOrganizationBillingFetching,
    isLoading: isOrgBillingLoading,
    refetch: refetchOrganizationBilling,
  } = useOrganizationBillingSummary(billingOrganizationId || '', {
    enabled: isOrganizationScope,
  })

  // A disabled query still returns its cached data, so a no-longer-sponsored org would keep it.
  const sponsored = isOrganizationScope && organizationBillingData?.data.sponsored === true
  const {
    data: sponsorshipData,
    isPending: isSponsorshipPending,
    isFetching: isSponsorshipFetching,
    refetch: refetchSponsorship,
  } = useOrganizationSponsorship(billingOrganizationId ?? '', {
    enabled: sponsored,
  })
  const sponsorship = sponsored ? (sponsorshipData ?? null) : null

  const updateUserLimit = useUpdateUsageLimit()
  const updateOrgLimit = useUpdateOrganizationUsageLimit()

  const billingUsageNotificationsEnabled = useBillingUsageNotifications()
  const updateGeneralSetting = useUpdateGeneralSetting()

  const { data: session } = useSession()
  const betterAuthSubscription = useSubscription()
  const openBillingPortal = useOpenBillingPortal()
  const endProTrial = useEndProTrial()

  const organizationBilling = organizationBillingData?.data
  const enterpriseSelfServe = isOrganizationScope
    ? (organizationBilling?.enterpriseSelfServe ?? null)
    : null
  const upgradeWorkspaceId = isOrganizationScope
    ? organizationBilling?.upgradeWorkspaceId
    : subscriptionData?.data?.upgradeWorkspaceId
  const upgradeHref = upgradeWorkspaceId ? buildUpgradeHref(upgradeWorkspaceId) : null
  const prefetchUpgrade = () => {
    if (upgradeHref) router.prefetch(upgradeHref)
  }

  const plan = isOrganizationScope
    ? (organizationBilling?.subscriptionPlan ?? 'free')
    : (subscriptionData?.data?.plan ?? 'free')
  const status = isOrganizationScope
    ? (organizationBilling?.subscriptionStatus ?? 'inactive')
    : (subscriptionData?.data?.status ?? 'inactive')
  const isLoading = isOrganizationScope ? isOrgBillingLoading : isSubscriptionLoading
  const isFetchedAfterMount = isOrganizationScope
    ? isOrganizationBillingFetchedAfterMount
    : isSubscriptionFetchedAfterMount
  const isFetching = isOrganizationScope ? isOrganizationBillingFetching : isSubscriptionFetching
  const billingError = isOrganizationScope ? organizationBillingError : subscriptionError

  const subscription = {
    isFree: isFree(plan),
    isPro: isPro(plan),
    isTeam: isTeam(plan),
    isEnterprise: isEnterprise(plan),
    isPaid: isPaid(plan) && hasPaidSubscriptionStatus(status),
    /**
     * True when the subscription is attached to an org (regardless of plan
     * name). Drives routing of usage-limit edits and whether we show pooled
     * or personal usage.
     */
    isOrgScoped: isOrganizationScope,
    plan,
    status,
    seats: isOrganizationScope
      ? (organizationBilling?.totalSeats ?? 0)
      : getEffectiveSeats(subscriptionData?.data),
  }

  const usage = {
    current: isOrganizationScope
      ? (organizationBilling?.totalCurrentUsage ?? 0)
      : (subscriptionData?.data?.usage?.current ?? 0),
    limit: isOrganizationScope
      ? (organizationBilling?.totalUsageLimit ?? 0)
      : (subscriptionData?.data?.usage?.limit ?? 0),
    percentUsed: isOrganizationScope
      ? organizationBilling?.totalUsageLimit
        ? (organizationBilling.totalCurrentUsage / organizationBilling.totalUsageLimit) * 100
        : 0
      : (subscriptionData?.data?.usage?.percentUsed ?? 0),
  }

  const isBlocked = isOrganizationScope
    ? Boolean(organizationBilling?.billingBlocked)
    : Boolean(subscriptionData?.data?.billingBlocked)

  const userRole = isOrganizationScope ? (organizationBilling?.userRole ?? 'member') : 'owner'
  const isTeamAdmin = isOrgAdminRole(userRole)
  const { actions: sponsorshipActions, modals: sponsorshipModals } = useSponsorshipActions(
    billingOrganizationId,
    sponsorship,
    userRole === 'owner'
  )
  const shouldUseOrganizationBillingContext = isOrganizationScope

  /**
   * Invoice lookup is safe to start with the payer query: the endpoint returns an empty list
   * when the payer has no Stripe customer. Waiting to derive `isFree` serialized two independent
   * requests for every paid account and organization.
   */
  const { data: invoicesData } = useInvoices({
    context: shouldUseOrganizationBillingContext ? 'organization' : 'user',
    organizationId: shouldUseOrganizationBillingContext
      ? (billingOrganizationId ?? undefined)
      : undefined,
  })

  const planIncludedAmount =
    subscription.isOrgScoped && organizationBilling
      ? organizationBilling.minimumBillingAmount
      : (subscriptionData?.data?.includedUsage ?? 0)

  const effectiveUsageLimit =
    subscription.isOrgScoped && organizationBilling
      ? organizationBilling.totalUsageLimit
      : usage.limit

  const effectiveCurrentUsage =
    subscription.isOrgScoped && organizationBilling?.totalCurrentUsage != null
      ? organizationBilling.totalCurrentUsage
      : usage.current

  /**
   * Goodwill credits are already baked into the usage limit by
   * `setUsageLimitForCredits` (limit = planBase + creditBalance). `covered` is
   * that same never-billed ceiling, so on-demand is "on" only when the limit is
   * raised above it — a credit grant alone must not read as on-demand.
   * Each scope reads its exact payer balance from the matching billing DTO.
   */
  const creditBalance = isOrganizationScope
    ? (organizationBilling?.creditBalance ?? 0)
    : (subscriptionData?.data?.creditBalance ?? 0)
  const covered = getCoveredUsage(planIncludedAmount, creditBalance)

  const isOnDemandActive = getIsOnDemandActive({
    isPaid: subscription.isPaid,
    planIncludedAmount,
    effectiveUsageLimit,
    covered,
  })

  /**
   * When usage already sits above `covered`, turning on-demand off would re-cap
   * the limit at current usage and the switch would bounce straight back on
   * (see `getOnDemandOffLimit`). Disable it and explain why via tooltip instead
   * of accepting a no-op click; it re-enables once usage drops back to/below
   * covered (e.g. the next billing reset).
   */
  const onDemandLockedOn = isOnDemandOffDisabled({
    isOnDemandActive,
    effectiveCurrentUsage,
    covered,
  })

  const hasUsablePaidAccess = subscription.isPaid
    ? hasUsableSubscriptionAccess(subscription.status, isBlocked)
    : false

  const permissions = getSubscriptionPermissions(
    {
      isFree: subscription.isFree,
      isPro: subscription.isPro,
      isTeam: subscription.isTeam,
      isEnterprise: subscription.isEnterprise,
      isPaid: subscription.isPaid,
      isOrgScoped: subscription.isOrgScoped,
      isEnterpriseSelfServe: enterpriseSelfServe !== null,
      hasUsableAccess: hasUsablePaidAccess,
      plan: subscription.plan || 'free',
      status: subscription.status || 'inactive',
    },
    { isTeamAdmin, userRole: userRole || 'member' }
  )

  /** A failed payment or an open dispute pauses the plan's usage. */
  const hasPaymentProblem = subscription.isPaid && !hasUsablePaidAccess
  const billingBlockedReason = isOrganizationScope
    ? organizationBilling?.billingBlockedReason
    : subscriptionData?.data?.billingBlockedReason
  const paymentProblemLabel =
    billingBlockedReason === 'dispute'
      ? 'Usage is paused while a payment dispute is open. Contact support to resolve it'
      : 'Payment failed. Update your payment method to resume usage'

  const isTogglingOnDemand = updateUserLimit.isPending || updateOrgLimit.isPending

  const handleToggleOnDemand = async () => {
    if (!permissions.canEditUsageLimit) {
      toast.error("Can't change on-demand usage", {
        description: 'Only organization admins can change on-demand usage.',
      })
      return
    }

    try {
      if (shouldUseOrganizationBillingContext && !billingOrganizationId) {
        throw new Error(
          'Organization billing context is unavailable. Please refresh and try again.'
        )
      }

      const nextLimit = isOnDemandActive
        ? getOnDemandOffLimit(effectiveCurrentUsage, covered)
        : ON_DEMAND_UNLIMITED

      if (shouldUseOrganizationBillingContext) {
        await updateOrgLimit.mutateAsync({
          organizationId: billingOrganizationId!,
          limit: nextLimit,
        })
      } else {
        await updateUserLimit.mutateAsync({ limit: nextLimit })
      }
    } catch (error) {
      logger.error('Failed to toggle on-demand billing', { error })
      toast.error("Couldn't update on-demand usage", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  const handleOpenBillingPortal = () => {
    if (!permissions.canManageBilling) {
      toast.error("Can't manage payment method", {
        description: 'Only organization admins can manage billing.',
      })
      return
    }
    const portalWindow = window.open('', '_blank')
    const context = subscription.isOrgScoped ? 'organization' : 'user'
    if (context === 'organization' && !billingOrganizationId) {
      portalWindow?.close()
      toast.error('Billing unavailable', {
        description: 'Organization billing context is unavailable. Please refresh and try again.',
      })
      return
    }
    openBillingPortal.mutate(
      {
        context,
        organizationId: billingOrganizationId ?? undefined,
        returnUrl: window.location.href,
      },
      {
        onSuccess: (data) => {
          if (portalWindow) portalWindow.location.href = data.url
          else window.location.href = data.url
        },
        onError: (error) => {
          portalWindow?.close()
          logger.error('Failed to open billing portal', { error })
          toast.error("Couldn't open billing portal", {
            description: getErrorMessage(error, 'Please try again in a moment.'),
          })
        },
      }
    )
  }

  const handleCancelSubscription = async () => {
    if (!permissions.canManageBilling) {
      toast.error("Can't cancel subscription", {
        description: 'Only organization admins can cancel the subscription.',
      })
      return
    }
    if (!betterAuthSubscription.cancel) return
    try {
      if (subscription.isOrgScoped && !billingOrganizationId) {
        throw new Error(
          'Organization billing context is unavailable. Please refresh and try again.'
        )
      }
      const referenceId = subscription.isOrgScoped ? billingOrganizationId : session?.user?.id
      const returnUrl = getBaseUrl() + window.location.pathname
      await betterAuthSubscription.cancel({
        returnUrl,
        referenceId: referenceId || '',
      })
    } catch (error) {
      logger.error('Failed to cancel subscription', { error })
      toast.error("Couldn't cancel subscription", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  const handleRestoreSubscription = async () => {
    if (!permissions.canManageBilling) {
      toast.error("Can't restore subscription", {
        description: 'Only organization admins can restore the subscription.',
      })
      return
    }
    if (!betterAuthSubscription.restore) return
    try {
      if (subscription.isOrgScoped && !billingOrganizationId) {
        throw new Error(
          'Organization billing context is unavailable. Please refresh and try again.'
        )
      }
      const referenceId = subscription.isOrgScoped ? billingOrganizationId : session?.user?.id
      await betterAuthSubscription.restore({ referenceId: referenceId || '' })
      if (isOrganizationScope) await refetchOrganizationBilling()
      else await refetchSubscription()
    } catch (error) {
      logger.error('Failed to restore subscription', { error })
      toast.error("Couldn't restore subscription", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  if (isLoading && !isFetchedAfterMount) return null
  if (isOrganizationScope ? !organizationBilling : !subscriptionData?.data) {
    return (
      <SettingsPanel>
        <SettingsQueryErrorState
          error={billingError}
          fallback='Failed to load billing information'
          isRetrying={isFetching}
          onRetry={() => {
            if (isOrganizationScope) void refetchOrganizationBilling()
            else void refetchSubscription()
          }}
        />
      </SettingsPanel>
    )
  }

  const planName = getDisplayPlanName(subscription.plan)
  const billingInterval = isOrganizationScope
    ? organizationBilling?.billingInterval
    : subscriptionData?.data?.billingInterval
  const billingPeriod = billingInterval === 'year' ? 'billed annually' : 'billed monthly'
  const organizationSubscriptionState = organizationBilling?.subscriptionState
  const planTitle = isOrganizationScope
    ? organizationSubscriptionState === 'lapsed'
      ? `Organization ${planName} plan ended`
      : `Organization ${planName} plan`
    : `Personal ${planName} plan`
  const priceText = billedThroughMarketplace
    ? subscription.isFree
      ? 'AWS Marketplace setup in progress'
      : 'Billed through AWS Marketplace'
    : sponsored
      ? sponsorship
        ? sponsoredPriceText(sponsorship)
        : 'Sponsored'
      : organizationSubscriptionState === 'free'
        ? 'No active organization subscription'
        : organizationSubscriptionState === 'lapsed'
          ? 'Choose a new plan for this organization'
          : subscription.isEnterprise
            ? 'Custom pricing'
            : `${formatMonthlyPlanPrice(getPlanTierDollars(subscription.plan), billingInterval === 'year')}${isOrganizationScope ? ' per user' : ''}/month, ${billingPeriod}`

  const periodEnd = isOrganizationScope
    ? (organizationBilling?.billingPeriodEnd ?? null)
    : (subscriptionData?.data?.periodEnd ?? null)
  const isCancelledAtPeriodEnd = isOrganizationScope
    ? organizationBilling?.cancelAtPeriodEnd === true
    : subscriptionData?.data?.cancelAtPeriodEnd === true

  const isTrialing = isTrialingSubscription(subscription)
  const weeklyRefreshDollars =
    getSubscriptionWeeklyRefreshDollars(subscription) *
    (isOrganizationScope ? subscription.seats || 1 : 1)

  const invoices = (invoicesData?.invoices ?? []).map((invoice) => ({
    id: invoice.id,
    date: formatDate(new Date(invoice.created * 1000)),
    amount: formatInvoiceAmount(invoice.total, invoice.currency),
    description: invoice.description,
    badge: getInvoiceStatusBadge(invoice.status),
    url: invoice.hostedInvoiceUrl ?? invoice.invoicePdf,
  }))

  const canManageBilling = permissions.canManageBilling
  const canExplorePlans = permissions.showUpgradePlans
  const hasEditableLimit = !subscription.isEnterprise || enterpriseSelfServe !== null
  const showUsageLimit = subscription.isPaid && hasEditableLimit
  // A sponsorship bills nothing past its allowance: its limit is shown, not changed.
  const showOnDemand = hasUsablePaidAccess && hasEditableLimit && !isTrialing && !sponsored

  const usageLimitCurrent =
    subscription.isOrgScoped && organizationBilling
      ? organizationBilling.totalUsageLimit
      : usage.limit

  // A self-serve Enterprise limit cannot fall below what the contract already covers.
  const usageLimitMinimum = enterpriseSelfServe ? covered : planIncludedAmount
  const explorePlansLabel = isOrganizationScope
    ? 'Explore organization plans'
    : 'Explore personal plans'

  const weeklyRefreshRow = subscription.isPaid && weeklyRefreshDollars > 0 && (
    <div className='flex items-center justify-between'>
      <span className='text-[var(--text-body)] text-small'>Weekly refresh</span>
      <span className='text-[var(--text-muted)] text-small'>
        +{formatCreditCost(weeklyRefreshDollars)}
      </span>
    </div>
  )

  return (
    <SettingsPanel>
      <div className='flex items-center justify-between gap-3'>
        <div className='flex items-center gap-2.5'>
          <div className='size-9 shrink-0'>
            <div className='flex size-full items-center justify-center rounded-xl border border-[var(--border-1)] bg-[var(--bg)]'>
              <Credit className='size-5 text-[var(--text-icon)]' />
            </div>
          </div>
          <div className='flex min-w-0 flex-col'>
            <div className='flex min-w-0 items-center gap-2'>
              <OverflowText label={planTitle} className='text-[var(--text-body)] text-sm' />
              {sponsored && <SponsoredBadge />}
            </div>
            <OverflowText label={priceText} className='text-[var(--text-muted)] text-caption' />
          </div>
        </div>
        {!subscription.isEnterprise &&
          marketplaceBilling.isResolved &&
          !billedThroughMarketplace &&
          (sponsored ? (
            <SponsoredExplorePlansChip label={explorePlansLabel} />
          ) : canExplorePlans && upgradeHref ? (
            <ChipLink
              href={upgradeHref}
              variant='border-shadow'
              onMouseEnter={prefetchUpgrade}
              onFocus={prefetchUpgrade}
            >
              {explorePlansLabel}
            </ChipLink>
          ) : (
            <Chip variant='border-shadow' disabled>
              {explorePlansLabel}
            </Chip>
          ))}
      </div>

      {sponsorshipActions && <SponsorshipEndingCallout actions={sponsorshipActions} />}

      {showUsageLimit && (
        <UsageLimitField
          currentLimit={usageLimitCurrent}
          minimumLimit={usageLimitMinimum}
          canEdit={permissions.canEditUsageLimit && !sponsored}
          context={shouldUseOrganizationBillingContext ? 'organization' : 'user'}
          organizationId={
            shouldUseOrganizationBillingContext ? (billingOrganizationId ?? undefined) : undefined
          }
        />
      )}

      {showOnDemand && (
        <SettingsSection label='Enable on-demand usage'>
          <div className='flex items-center justify-between'>
            <Label htmlFor='on-demand-usage'>Allow usage to go past included usage</Label>
            {onDemandLockedOn ? (
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <span className='inline-flex'>
                    <Switch
                      id='on-demand-usage'
                      checked
                      disabled
                      onCheckedChange={handleToggleOnDemand}
                    />
                  </span>
                </Tooltip.Trigger>
                <Tooltip.Content className='max-w-[260px]'>
                  <p>
                    {
                      "Your usage is above your plan's included amount, so on-demand can't be turned off yet. It turns off once usage drops below it — at the latest when your billing period resets."
                    }
                  </p>
                </Tooltip.Content>
              </Tooltip.Root>
            ) : (
              <Switch
                id='on-demand-usage'
                checked={isOnDemandActive}
                disabled={isTogglingOnDemand || !permissions.canEditUsageLimit}
                onCheckedChange={handleToggleOnDemand}
              />
            )}
          </div>
        </SettingsSection>
      )}

      {!isOrganizationScope && !subscription.isFree && !subscription.isEnterprise && (
        <SettingsSection label='Usage notifications'>
          <div className='flex items-center justify-between'>
            <Label htmlFor='usage-notifications'>Email me when I reach 80% usage</Label>
            <Switch
              id='usage-notifications'
              checked={!!billingUsageNotificationsEnabled}
              disabled={updateGeneralSetting.isPending}
              onCheckedChange={(value: boolean) => {
                if (value !== billingUsageNotificationsEnabled) {
                  updateGeneralSetting.mutate({
                    key: 'billingUsageNotificationsEnabled',
                    value,
                  })
                }
              }}
            />
          </div>
        </SettingsSection>
      )}

      {(subscription.isPaid || subscription.isEnterprise) && (
        <SettingsSection label='Subscription'>
          <div className='flex flex-col gap-4'>
            {sponsored &&
              (sponsorshipActions ? (
                <SponsorshipSubscriptionRows actions={sponsorshipActions}>
                  {weeklyRefreshRow}
                </SponsorshipSubscriptionRows>
              ) : isSponsorshipPending ? (
                <div className='flex flex-col gap-2'>
                  <Skeleton className='h-4 w-1/2' />
                  <Skeleton className='h-4 w-1/3' />
                </div>
              ) : (
                // Settled without a sponsorship (an error, or none while the summary still says
                // sponsored): say so and offer a retry; the sponsored-only controls stay hidden.
                <div className='flex items-center justify-between'>
                  <span className='text-[var(--text-muted)] text-small'>
                    Couldn't load the sponsorship details
                  </span>
                  <Chip disabled={isSponsorshipFetching} onClick={() => void refetchSponsorship()}>
                    Retry
                  </Chip>
                </div>
              ))}

            {periodEnd && !sponsored && (
              <div className='flex items-center justify-between'>
                <span className='text-[var(--text-body)] text-small'>
                  {getPeriodEndLabel(isCancelledAtPeriodEnd, isTrialing)}
                </span>
                <span className='text-[var(--text-muted)] text-small'>
                  {new Date(periodEnd).toLocaleDateString()}
                </span>
              </div>
            )}

            {isTrialing && !isOrganizationScope && canManageBilling && !isCancelledAtPeriodEnd && (
              <div className='flex items-center justify-between'>
                <span className='text-[var(--text-body)] text-small'>
                  End the trial and start paying today
                </span>
                <Chip
                  disabled={endProTrial.isPending}
                  onClick={() =>
                    endProTrial.mutate(undefined, {
                      onSuccess: () => toast.success('Your paid plan has started'),
                      onError: (error) =>
                        toast.error("Couldn't start your paid plan", {
                          description: getErrorMessage(error, 'Please try again.'),
                        }),
                    })
                  }
                >
                  Start paid plan
                </Chip>
              </div>
            )}

            {!sponsored && weeklyRefreshRow}

            {sponsored ? null : enterpriseSelfServe && billingOrganizationId ? (
              <EnterprisePaymentMethodRow
                organizationId={billingOrganizationId}
                canManage={permissions.canManageEnterprisePayment}
              />
            ) : (
              <div className='flex items-center justify-between'>
                <span className='text-[var(--text-body)] text-small'>
                  {hasPaymentProblem ? paymentProblemLabel : 'Payment method'}
                </span>
                <Chip
                  variant={hasPaymentProblem ? 'primary' : undefined}
                  disabled={!canManageBilling || openBillingPortal.isPending}
                  onClick={handleOpenBillingPortal}
                >
                  Manage in Stripe
                </Chip>
              </div>
            )}

            {!subscription.isEnterprise && !sponsored && (
              <div className='flex items-center justify-between'>
                <span className='text-[var(--text-body)] text-small'>
                  {isCancelledAtPeriodEnd ? 'Subscription canceled' : 'Cancel subscription'}
                </span>
                {isCancelledAtPeriodEnd ? (
                  <Chip
                    variant='primary'
                    disabled={!canManageBilling}
                    onClick={handleRestoreSubscription}
                  >
                    Restore
                  </Chip>
                ) : (
                  <Chip
                    variant='destructive'
                    disabled={!canManageBilling}
                    onClick={handleCancelSubscription}
                  >
                    Cancel
                  </Chip>
                )}
              </div>
            )}
          </div>
        </SettingsSection>
      )}

      {enterpriseSelfServe && (
        <EnterpriseSeatsSection
          terms={enterpriseSelfServe}
          billingInterval={billingInterval ?? 'year'}
        />
      )}

      <AwsMarketplaceSubscriptionSection organizationId={billingOrganizationId} />
      {isOrganizationScope && (
        <AwsMarketplaceSubscriptionSection
          organizationId={null}
          label='AWS Marketplace subscription on your account'
        />
      )}

      {!subscription.isFree && invoices.length > 0 && (
        <SettingsSection label='Invoices'>
          <div className='-mx-2 flex flex-col gap-y-0.5'>
            {invoices.map((invoice) => {
              const rowClassName =
                'flex items-center gap-2.5 rounded-lg p-2 text-left transition-colors'
              const rowContent = (
                <>
                  <span className='shrink-0 text-[var(--text-body)] text-sm'>{invoice.date}</span>
                  <Badge variant={invoice.badge.variant} size='sm'>
                    {invoice.badge.label}
                  </Badge>
                  <span className='shrink-0 text-[var(--text-muted)] text-caption'>
                    {invoice.amount}
                  </span>
                  <span className='min-w-0 flex-1 truncate text-[var(--text-muted)] text-caption'>
                    {invoice.description ?? ''}
                  </span>
                  <ArrowRight className={RESOURCE_ROW_ARROW_CLASSES} />
                </>
              )

              return invoice.url ? (
                <a
                  key={invoice.id}
                  href={invoice.url}
                  target='_blank'
                  rel='noopener noreferrer'
                  className={cn(rowClassName, 'hover-hover:bg-[var(--surface-active)]')}
                >
                  {rowContent}
                </a>
              ) : (
                <div key={invoice.id} className={cn(rowClassName, 'cursor-default')}>
                  {rowContent}
                </div>
              )
            })}

            {invoicesData?.hasMore && (
              <button
                type='button'
                onClick={handleOpenBillingPortal}
                disabled={openBillingPortal.isPending || !canManageBilling}
                aria-label='View all invoices'
                className={cn(
                  chipVariants({ fullWidth: true }),
                  'text-[var(--text-muted)] text-small'
                )}
              >
                View all
              </button>
            )}
          </div>
        </SettingsSection>
      )}

      {!isOrganizationScope && !subscription.isEnterprise && (
        <CreditUsageSection href={creditUsageHref} />
      )}

      {sponsorshipActions && billingOrganizationId && (
        <SponsorshipModals
          organizationId={billingOrganizationId}
          actions={sponsorshipActions}
          modals={sponsorshipModals}
        />
      )}
    </SettingsPanel>
  )
}
