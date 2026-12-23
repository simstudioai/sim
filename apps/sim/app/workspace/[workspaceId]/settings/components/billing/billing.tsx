'use client'
import { ActivityRow, Badge, Chip, ChipLink, Credit, OverflowText, Switch, toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole } from '@sim/platform-authz/predicates'
import { formatDate } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { useSession, useSubscription } from '@/lib/auth/client'
import { ON_DEMAND_UNLIMITED, USAGE_UNAVAILABLE_MESSAGE } from '@/lib/billing/constants'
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
import {
  SponsoredBadge,
  SponsoredExplorePlansChip,
  sponsoredPriceText,
  SponsorshipEndingCallout,
  SponsorshipModals,
  SponsorshipSubscriptionRows,
  useSponsorshipActions,
} from '@/app/workspace/[workspaceId]/settings/components/billing/components/sponsorship/sponsorship'
import { UsageLimitField } from '@/app/workspace/[workspaceId]/settings/components/billing/components/usage-limit-field/usage-limit-field'
import { getSubscriptionPermissions } from '@/app/workspace/[workspaceId]/settings/components/billing/subscription-permissions'
import { SeatsSection } from '@/app/workspace/[workspaceId]/settings/components/seats-section'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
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

function getPeriodEndRow(
  isCancelledAtPeriodEnd: boolean,
  isTrialing: boolean
): { label: string; description?: string } {
  if (isCancelledAtPeriodEnd) return { label: 'Access until' }
  if (isTrialing) {
    return { label: 'Free trial ends', description: 'Your paid plan starts after this date' }
  }
  return { label: 'Next billing date' }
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

  const subscriptionQuery = useSubscriptionData({
    includeOrg: false,
    enabled: !isOrganizationScope,
  })
  const {
    error: subscriptionError,
    isFetchedAfterMount: isSubscriptionFetchedAfterMount,
    isFetching: isSubscriptionFetching,
    isLoading: isSubscriptionLoading,
    refetch: refetchSubscription,
  } = subscriptionQuery
  const subscriptionData = isBlockingQueryError(subscriptionQuery)
    ? undefined
    : subscriptionQuery.data
  const billingOrganizationId = isOrganizationScope ? (organizationId ?? null) : null
  const marketplaceBilling = useAwsMarketplaceBilling(billingOrganizationId)
  const { billedThroughMarketplace } = marketplaceBilling

  const organizationBillingQuery = useOrganizationBillingSummary(billingOrganizationId || '', {
    enabled: isOrganizationScope,
  })
  const {
    error: organizationBillingError,
    isFetchedAfterMount: isOrganizationBillingFetchedAfterMount,
    isFetching: isOrganizationBillingFetching,
    isLoading: isOrgBillingLoading,
    refetch: refetchOrganizationBilling,
  } = organizationBillingQuery
  const organizationBillingData = isBlockingQueryError(organizationBillingQuery)
    ? undefined
    : organizationBillingQuery.data

  // A disabled query still returns its cached data, so a no-longer-sponsored org would keep it.
  const sponsored = isOrganizationScope && organizationBillingData?.data.sponsored === true
  const sponsorshipQuery = useOrganizationSponsorship(billingOrganizationId ?? '', {
    enabled: sponsored,
  })
  const {
    error: sponsorshipError,
    isPending: isSponsorshipPending,
    isFetching: isSponsorshipFetching,
    refetch: refetchSponsorship,
  } = sponsorshipQuery
  const sponsorshipData = isBlockingQueryError(sponsorshipQuery) ? undefined : sponsorshipQuery.data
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
  const invoicesQuery = useInvoices({
    context: shouldUseOrganizationBillingContext ? 'organization' : 'user',
    organizationId: shouldUseOrganizationBillingContext
      ? (billingOrganizationId ?? undefined)
      : undefined,
  })
  const invoicesData = isBlockingQueryError(invoicesQuery) ? undefined : invoicesQuery.data

  const planIncludedAmount =
    subscription.isOrgScoped && organizationBilling
      ? organizationBilling.minimumBillingAmount
      : (subscriptionData?.data?.includedUsage ?? 0)

  const effectiveUsageLimit = isOrganizationScope
    ? (organizationBilling?.totalUsageLimit ?? 0)
    : (subscriptionData?.data?.usage?.limit ?? 0)

  const effectiveCurrentUsage = isOrganizationScope
    ? (organizationBilling?.totalCurrentUsage ?? null)
    : (subscriptionData?.data?.usage?.current ?? 0)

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
    try {
      if (shouldUseOrganizationBillingContext && !billingOrganizationId) {
        throw new Error('Billing is unavailable. Refresh and try again')
      }

      let nextLimit = ON_DEMAND_UNLIMITED
      if (isOnDemandActive) {
        if (effectiveCurrentUsage === null) throw new Error(USAGE_UNAVAILABLE_MESSAGE)
        nextLimit = getOnDemandOffLimit(effectiveCurrentUsage, covered)
      }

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
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  const handleOpenBillingPortal = () => {
    const portalWindow = window.open('', '_blank')
    const context = subscription.isOrgScoped ? 'organization' : 'user'
    if (context === 'organization' && !billingOrganizationId) {
      portalWindow?.close()
      toast.error("Couldn't open billing portal", { description: 'Refresh and try again' })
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
            description: getUserFacingErrorMessage(error, ''),
          })
        },
      }
    )
  }

  const handleCancelSubscription = async () => {
    if (!betterAuthSubscription.cancel) return
    try {
      if (subscription.isOrgScoped && !billingOrganizationId) {
        throw new Error('Billing is unavailable. Refresh and try again')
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
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  const handleRestoreSubscription = async () => {
    if (!betterAuthSubscription.restore) return
    try {
      if (subscription.isOrgScoped && !billingOrganizationId) {
        throw new Error('Billing is unavailable. Refresh and try again')
      }
      const referenceId = subscription.isOrgScoped ? billingOrganizationId : session?.user?.id
      await betterAuthSubscription.restore({ referenceId: referenceId || '' })
      if (isOrganizationScope) await refetchOrganizationBilling()
      else await refetchSubscription()
    } catch (error) {
      logger.error('Failed to restore subscription', { error })
      toast.error("Couldn't restore subscription", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  if (isLoading && !isFetchedAfterMount) return null
  if (isOrganizationScope ? !organizationBilling : !subscriptionData?.data) {
    return (
      <SettingsPanel>
        <SettingsQueryErrorState
          error={billingError}
          fallback="Couldn't load billing information"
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

  // A self-serve Enterprise limit cannot fall below what the contract already covers.
  const usageLimitMinimum = enterpriseSelfServe ? covered : planIncludedAmount
  const explorePlansLabel = isOrganizationScope
    ? 'Explore organization plans'
    : 'Explore personal plans'

  /** The Payment method row's `Manage in Stripe` opens the same portal as the invoices' View all. */
  const showsStripePortalRow =
    (subscription.isPaid || subscription.isEnterprise) &&
    !sponsored &&
    !(enterpriseSelfServe && billingOrganizationId)

  const weeklyRefreshRow = subscription.isPaid && weeklyRefreshDollars > 0 && (
    <SettingsRow label='Weekly refresh'>
      <span className='text-sm text-[var(--text-primary)]'>
        +{formatCreditCost(weeklyRefreshDollars)}
      </span>
    </SettingsRow>
  )

  return (
    <SettingsPanel>
      {billingError && (
        <SettingsQueryErrorState
          error={billingError}
          fallback="Couldn't load billing information"
          isRetrying={isFetching}
          onRetry={() => {
            if (isOrganizationScope) void refetchOrganizationBilling()
            else void refetchSubscription()
          }}
        />
      )}
      {marketplaceBilling.error && (
        <SettingsQueryErrorState
          error={marketplaceBilling.error}
          fallback="Couldn't check AWS Marketplace billing"
          isRetrying={marketplaceBilling.isRetrying}
          onRetry={marketplaceBilling.retry}
        />
      )}
      <SettingsSection label='Plan'>
        <SettingsRow
          leading={<Credit className='size-4 text-[var(--text-icon)]' />}
          label={
            <span className='flex min-w-0 items-center gap-2'>
              <OverflowText label={planTitle} className='text-sm text-[var(--text-primary)]' />
              {sponsored && <SponsoredBadge />}
            </span>
          }
          description={priceText}
        >
          {!subscription.isEnterprise &&
            marketplaceBilling.isResolved &&
            !billedThroughMarketplace &&
            (sponsored ? (
              <SponsoredExplorePlansChip label={explorePlansLabel} />
            ) : canExplorePlans && upgradeHref ? (
              <ChipLink
                variant='border-shadow'
                href={upgradeHref}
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
        </SettingsRow>
      </SettingsSection>

      {sponsorshipActions && <SponsorshipEndingCallout actions={sponsorshipActions} />}

      {showUsageLimit && (
        <UsageLimitField
          currentLimit={effectiveUsageLimit}
          minimumLimit={usageLimitMinimum}
          canEdit={permissions.canEditUsageLimit && !sponsored}
          context={shouldUseOrganizationBillingContext ? 'organization' : 'user'}
          organizationId={
            shouldUseOrganizationBillingContext ? (billingOrganizationId ?? undefined) : undefined
          }
        />
      )}

      {showOnDemand && (
        <SettingsSection label='On-demand usage'>
          <SettingsRow
            htmlFor='on-demand-usage'
            label='Allow on-demand usage'
            description={
              onDemandLockedOn
                ? effectiveCurrentUsage === null
                  ? USAGE_UNAVAILABLE_MESSAGE
                  : "Can't be turned off until your usage is back within your plan"
                : "Keep running past your plan's included amount"
            }
          >
            <Switch
              id='on-demand-usage'
              checked={onDemandLockedOn || isOnDemandActive}
              disabled={onDemandLockedOn || isTogglingOnDemand || !permissions.canEditUsageLimit}
              onCheckedChange={handleToggleOnDemand}
            />
          </SettingsRow>
        </SettingsSection>
      )}

      {!isOrganizationScope && !subscription.isFree && !subscription.isEnterprise && (
        <SettingsSection label='Usage notifications'>
          <SettingsRow
            htmlFor='usage-notifications'
            label='Usage alerts'
            description='Email me when I reach 80% usage'
          >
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
          </SettingsRow>
        </SettingsSection>
      )}

      {(subscription.isPaid || subscription.isEnterprise) &&
        sponsored &&
        (sponsorshipError || (!sponsorshipActions && !isSponsorshipPending)) && (
          // Settled without a sponsorship (an error, or none while the summary still says
          // sponsored): say so and offer a retry. Every other Subscription row is for unsponsored
          // plans, so the section is left out rather than painted empty.
          <SettingsQueryErrorState
            error={sponsorshipError}
            fallback="Couldn't load the sponsorship details"
            isRetrying={isSponsorshipFetching}
            onRetry={() => void refetchSponsorship()}
          />
        )}

      {(subscription.isPaid || subscription.isEnterprise) && (!sponsored || sponsorshipActions) && (
        <SettingsSection label='Subscription'>
          {sponsored && sponsorshipActions && (
            <SponsorshipSubscriptionRows actions={sponsorshipActions}>
              {weeklyRefreshRow}
            </SponsorshipSubscriptionRows>
          )}

          {periodEnd && !sponsored && (
            <SettingsRow {...getPeriodEndRow(isCancelledAtPeriodEnd, isTrialing)}>
              <span className='text-sm text-[var(--text-primary)]'>
                {formatDate(new Date(periodEnd))}
              </span>
            </SettingsRow>
          )}

          {isTrialing && !isOrganizationScope && canManageBilling && !isCancelledAtPeriodEnd && (
            <SettingsRow label='End trial' description='End the trial and start paying today'>
              <Chip
                variant='border-shadow'
                disabled={endProTrial.isPending}
                onClick={() =>
                  endProTrial.mutate(undefined, {
                    onSuccess: () => toast.success('Your paid plan has started'),
                    onError: (error) =>
                      toast.error("Couldn't start your paid plan", {
                        description: getUserFacingErrorMessage(error, ''),
                      }),
                  })
                }
              >
                Start paid plan
              </Chip>
            </SettingsRow>
          )}

          {!sponsored && weeklyRefreshRow}

          {sponsored ? null : enterpriseSelfServe && billingOrganizationId ? (
            <EnterprisePaymentMethodRow
              organizationId={billingOrganizationId}
              canManage={permissions.canManageEnterprisePayment}
            />
          ) : (
            canManageBilling && (
              <SettingsRow
                label='Payment method'
                description={
                  hasPaymentProblem ? (
                    <span className='text-[var(--text-error)]'>{paymentProblemLabel}</span>
                  ) : undefined
                }
              >
                <Chip
                  variant='border-shadow'
                  disabled={openBillingPortal.isPending}
                  onClick={handleOpenBillingPortal}
                >
                  Manage in Stripe
                </Chip>
              </SettingsRow>
            )
          )}

          {!subscription.isEnterprise && !sponsored && canManageBilling && (
            <SettingsRow
              label={isCancelledAtPeriodEnd ? 'Subscription canceled' : 'Cancel subscription'}
              description={
                isCancelledAtPeriodEnd
                  ? 'Restore it to keep your plan after this period'
                  : 'Stop your plan at the end of this period'
              }
            >
              {isCancelledAtPeriodEnd ? (
                <Chip variant='border-shadow' onClick={handleRestoreSubscription}>
                  Restore
                </Chip>
              ) : (
                <Chip variant='border-shadow' onClick={handleCancelSubscription} destructiveHover>
                  Cancel
                </Chip>
              )}
            </SettingsRow>
          )}
        </SettingsSection>
      )}

      {enterpriseSelfServe && (
        <SeatsSection
          contract={{ terms: enterpriseSelfServe, billingInterval: billingInterval ?? 'year' }}
        />
      )}

      <AwsMarketplaceSubscriptionSection organizationId={billingOrganizationId} />
      {isOrganizationScope && (
        <AwsMarketplaceSubscriptionSection
          organizationId={null}
          label='AWS Marketplace subscription on your account'
        />
      )}

      {!subscription.isFree && invoicesQuery.error && (
        <SettingsQueryErrorState
          error={invoicesQuery.error}
          fallback="Couldn't load invoices"
          isRetrying={invoicesQuery.isFetching}
          onRetry={() => void invoicesQuery.refetch()}
        />
      )}

      {!subscription.isFree && invoices.length > 0 && (
        <SettingsList
          title='Invoices'
          actions={
            invoicesData?.hasMore && !showsStripePortalRow && canManageBilling ? (
              <Chip
                onClick={handleOpenBillingPortal}
                disabled={openBillingPortal.isPending}
                aria-label='View all invoices'
              >
                View all
              </Chip>
            ) : undefined
          }
        >
          {invoices.map((invoice) => {
            const row = {
              title: invoice.date,
              detail: invoice.description ?? undefined,
              textMetadata: (
                <>
                  {invoice.amount}
                  <Badge variant={invoice.badge.variant}>{invoice.badge.label}</Badge>
                </>
              ),
            }
            return invoice.url ? (
              <ActivityRow key={invoice.id} {...row} href={invoice.url} />
            ) : (
              <ActivityRow key={invoice.id} {...row} readOnly />
            )
          })}
        </SettingsList>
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
