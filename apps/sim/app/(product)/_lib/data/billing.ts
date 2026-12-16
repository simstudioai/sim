'use client'

import { useEffect, useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole } from '@sim/platform-authz/predicates'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryClient } from '@tanstack/react-query'
import type { InvoicesApiResponse } from '@/lib/api/contracts/subscription'
import { useSubscription } from '@/lib/auth/client'
import { ON_DEMAND_UNLIMITED, USAGE_UNAVAILABLE_MESSAGE } from '@/lib/billing/constants'
import { dollarsToCredits, formatCreditCost } from '@/lib/billing/credits/conversion'
import { formatInvoiceAmount, getInvoiceStatusBadge } from '@/lib/billing/invoices'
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
import { getSubscriptionPermissions } from '@/lib/billing/subscription-permissions'
import {
  getSubscriptionWeeklyRefreshDollars,
  hasPaidSubscriptionStatus,
  hasUsableSubscriptionAccess,
  isTrialingSubscription,
} from '@/lib/billing/subscriptions/utils'
import { isUsageLimitDraftDirty, resolveUsageLimitDraft } from '@/lib/billing/usage-limit-draft'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { toast } from '@/lib/toast/sink'
import {
  enterpriseSeatRows,
  useEnterprisePaymentMethod,
} from '@/app/(product)/_lib/data/enterprise-billing'
import {
  type PlatformOrganization,
  surfaceHref,
} from '@/app/(product)/_lib/data/organization-model'
import { useFixtureSettingsActions } from '@/app/(product)/_lib/data/settings-providers'
import { useSponsorship } from '@/app/(product)/_lib/data/sponsorship'
import { queryView } from '@/app/(product)/_lib/shared/query-view'
import { formatCalendarDate, formatInstantDate } from '@/app/(product)/_lib/shared/time'
import { useAwsMarketplaceBilling } from '@/hooks/queries/aws-marketplace'
import { useUpdateOrganizationUsageLimit } from '@/hooks/queries/organization'
import { useOrganizationBillingSummary } from '@/hooks/queries/organization-billing-summary'
import {
  useEndProTrial,
  useInvoices,
  useOpenBillingPortal,
  useUpdateUsageLimit,
} from '@/hooks/queries/subscription'
import { organizationKeys } from '@/hooks/queries/utils/organization-keys'
import { useSettingsUnsavedGuard } from '@/hooks/use-settings-unsaved-guard'

const logger = createLogger('PlatformBilling')

/** Delay before a usage-limit edit is saved once the viewer stops typing. */
const AUTOSAVE_DELAY_MS = 1000

function reportFailure(title: string, error: unknown) {
  toast.error(title, { description: getErrorMessage(error, 'Please try again in a moment.') })
}

/**
 * Where an organization's Billing acts. A personal organization's billing is its owner's own,
 * exactly as before personal organizations: their invoices, their billing portal and their
 * subscription (cancelled or restored without an organization reference). A team acts on the
 * organization.
 */
function billingScope(organizationId: string, personal: boolean) {
  return personal
    ? {
        invoices: { context: 'user' as const },
        portal: { context: 'user' as const },
        subscriptionReference: {},
      }
    : {
        invoices: { context: 'organization' as const, organizationId },
        portal: { context: 'organization' as const, organizationId },
        subscriptionReference: { referenceId: organizationId },
      }
}

/** Saves the usage limit where {@link billingScope} bills: the owner's or the organization's. */
function useUsageLimitUpdate(organizationId: string, personal: boolean) {
  const queryClient = useQueryClient()
  const organizationLimit = useUpdateOrganizationUsageLimit()
  const personalLimit = useUpdateUsageLimit()
  return {
    isPending: personal ? personalLimit.isPending : organizationLimit.isPending,
    async mutateAsync(limit: number) {
      if (!personal) return organizationLimit.mutateAsync({ organizationId, limit })
      const result = await personalLimit.mutateAsync({ limit })
      await queryClient.invalidateQueries({
        queryKey: organizationKeys.billingSummary(organizationId),
      })
      return result
    },
  }
}

type UsageLimitUpdate = ReturnType<typeof useUsageLimitUpdate>

/** Stripe invoices as rows: date, amount and status, linking the hosted invoice when asked to. */
export function invoiceRows(invoices: InvoicesApiResponse['invoices'], linked: boolean) {
  return invoices.map((invoice) => ({
    id: invoice.id,
    date: formatInstantDate(invoice.created * 1000),
    amount: formatInvoiceAmount(invoice.total, invoice.currency),
    description: invoice.description,
    statusLabel: getInvoiceStatusBadge(invoice.status).label,
    url: linked ? (invoice.hostedInvoiceUrl ?? invoice.invoicePdf) : null,
  }))
}

/**
 * The organization's subscription, with the legacy panel's rules. A failed read is an error, never
 * a plan: nothing here reports over-limit or blocked from a summary that did not load, so usage that
 * is merely unavailable never reads as usage that is over.
 */
export function useBillingSection(organization: PlatformOrganization) {
  const organizationId = organization.organization.id
  const personal = organization.settingsFeatures.personal
  const summary = useOrganizationBillingSummary(organizationId)
  const scope = billingScope(organizationId, personal)
  const invoiceList = useInvoices(scope.invoices)
  const updateLimit = useUsageLimitUpdate(organizationId, personal)
  const portal = useOpenBillingPortal()
  const endTrial = useEndProTrial()
  const subscriptionClient = useSubscription()
  const fixture = useFixtureSettingsActions()
  /** A personal plan bought on AWS Marketplace is licensed to the owner's account. */
  const marketplace = useAwsMarketplaceBilling(personal ? null : organizationId)

  const billing = summary.data?.data
  const plan = billing?.subscriptionPlan ?? 'free'
  const status = billing?.subscriptionStatus ?? 'inactive'
  const enterprise = isEnterprise(plan)
  const free = isFree(plan)
  const paid = isPaid(plan) && hasPaidSubscriptionStatus(status)
  const usablePaidAccess =
    paid && hasUsableSubscriptionAccess(status, Boolean(billing?.billingBlocked))
  /** A sponsorship bills nothing past its allowance: its limit is shown, not changed. */
  const sponsored = billing?.sponsored === true
  const enterpriseSelfServe = billing?.enterpriseSelfServe ?? null
  const trialing = isTrialingSubscription({ status })
  const permissions = getSubscriptionPermissions(
    {
      isFree: free,
      isPro: isPro(plan),
      isTeam: isTeam(plan),
      isEnterprise: enterprise,
      isPaid: paid,
      isOrgScoped: !personal,
      isEnterpriseSelfServe: enterpriseSelfServe !== null,
      hasUsableAccess: usablePaidAccess,
      plan,
      status,
    },
    personal
      ? { isTeamAdmin: false, userRole: 'owner' }
      : { isTeamAdmin: isOrgAdminRole(billing?.userRole), userRole: billing?.userRole ?? 'member' }
  )
  const canManage = permissions.canManageBilling
  const canEditLimit = permissions.canEditUsageLimit && !sponsored
  const sponsorship = useSponsorship(organizationId, sponsored, billing?.userRole === 'owner')
  const enterprisePayment = useEnterprisePaymentMethod(
    organizationId,
    permissions.canManageEnterprisePayment
  )

  const included = billing?.minimumBillingAmount ?? 0
  const limit = billing?.totalUsageLimit ?? 0
  /** Null when the period's usage could not be read in time: on-demand then stays locked on. */
  const current = billing?.totalCurrentUsage ?? null
  const covered = getCoveredUsage(included, billing?.creditBalance ?? 0)
  const onDemandActive = getIsOnDemandActive({
    isPaid: paid,
    planIncludedAmount: included,
    effectiveUsageLimit: limit,
    covered,
  })
  const onDemandLocked = isOnDemandOffDisabled({
    isOnDemandActive: onDemandActive,
    effectiveCurrentUsage: current,
    covered,
  })
  /** A failed payment or an open dispute pauses the plan's usage. */
  const paymentProblem = paid && !usablePaidAccess
  const hasEditableLimit = !enterprise || enterpriseSelfServe !== null

  const planName = getDisplayPlanName(plan)
  const interval = billing?.billingInterval === 'year' ? 'billed annually' : 'billed monthly'
  const state = billing?.subscriptionState
  const weeklyRefresh =
    getSubscriptionWeeklyRefreshDollars({ plan, status }) * (billing?.totalSeats || 1)
  const upgradeHref = fixture ? null : surfaceHref(organization, '/settings/billing/plans')

  function openPortal() {
    if (fixture || !canManage) return
    portal.open({ ...scope.portal, returnUrl: window.location.href }, (error) => {
      logger.error('Failed to open billing portal', { error })
      reportFailure("Couldn't open billing portal", error)
    })
  }

  return {
    ...queryView(summary),
    error: summary.error
      ? getErrorMessage(summary.error, 'Failed to load billing information')
      : '',
    planTitle: state === 'lapsed' ? `${planName} plan ended` : `${planName} plan`,
    priceText: marketplace.billedThroughMarketplace
      ? free
        ? 'AWS Marketplace setup in progress'
        : 'Billed through AWS Marketplace'
      : sponsored
        ? sponsorship.priceText
        : state === 'free'
          ? personal
            ? 'Free'
            : 'No active organization subscription'
          : state === 'lapsed'
            ? 'Choose a new plan for this organization'
            : enterprise
              ? 'Custom pricing'
              : `${formatMonthlyPlanPrice(getPlanTierDollars(plan), billing?.billingInterval === 'year')}${personal ? '' : ' per user'}/month, ${interval}`,
    personal,
    sponsored,
    sponsorship,
    /** An unresolved Marketplace lookup gates plan changes the same as Marketplace billing does. */
    showExplorePlans:
      !enterprise && marketplace.isResolved && !marketplace.billedThroughMarketplace,
    explorePlansHref: permissions.showUpgradePlans && !sponsored ? upgradeHref : null,
    explorePlansDisabledReason: sponsored
      ? 'Plan changes are unavailable while the organization is sponsored'
      : undefined,
    explorePlansLabel: personal ? 'Explore plans' : 'Explore organization plans',
    showUsageLimit: paid && hasEditableLimit,
    usageLimit: {
      current: limit,
      /** A self-serve Enterprise limit cannot fall below what the contract already covers. */
      minimum: enterpriseSelfServe ? covered : included,
      canEdit: canEditLimit,
      update: updateLimit,
    },
    showOnDemand: usablePaidAccess && hasEditableLimit && !trialing && !sponsored,
    onDemand: {
      active: onDemandActive,
      locked: onDemandLocked,
      /** Why the switch is locked when the usage read did not finish, or null. */
      unavailableReason: current === null ? USAGE_UNAVAILABLE_MESSAGE : null,
      disabled: onDemandLocked || updateLimit.isPending || !canEditLimit,
      toggle: async () => {
        if (!canEditLimit || onDemandLocked || updateLimit.isPending) return
        try {
          let nextLimit = ON_DEMAND_UNLIMITED
          if (onDemandActive) {
            if (current === null) throw new Error(USAGE_UNAVAILABLE_MESSAGE)
            nextLimit = getOnDemandOffLimit(current, covered)
          }
          await updateLimit.mutateAsync(nextLimit)
        } catch (error) {
          logger.error('Failed to toggle on-demand billing', { error })
          reportFailure("Couldn't update on-demand usage", error)
        }
      },
    },
    showSubscription: paid || enterprise,
    /** The owner's own credit usage; a team reads its usage in Insights. */
    showCreditUsage: personal,
    /** The 80% usage email is offered only on personal billing. */
    showUsageNotifications: personal && !free && !enterprise,
    periodEndLabel: billing?.cancelAtPeriodEnd
      ? 'Access until'
      : trialing
        ? 'Free trial ends'
        : 'Next billing date',
    /** A sponsorship's own end date stands in for the billing period's. */
    periodEnd:
      billing?.billingPeriodEnd && !sponsored
        ? formatCalendarDate(billing.billingPeriodEnd.slice(0, 10), 'full')
        : null,
    /** A personal trial's owner can end it early and start paying today. */
    canStartPaidPlan: trialing && personal && canManage && billing?.cancelAtPeriodEnd !== true,
    startPaidPlan: async () => {
      await endTrial.mutateAsync()
      await summary.refetch()
      toast.success('Your paid plan has started')
    },
    weeklyRefresh: paid && weeklyRefresh > 0 ? `+${formatCreditCost(weeklyRefresh)}` : null,
    canManage,
    /** Self-serve Enterprise pays by invoice or auto-pay, not through the Stripe portal. */
    enterprisePayment: enterpriseSelfServe && !sponsored ? enterprisePayment : null,
    seatRows: enterpriseSelfServe
      ? enterpriseSeatRows(enterpriseSelfServe, billing?.billingInterval ?? 'year')
      : null,
    /** While sponsored, the sponsorship's rows say how it is paid. */
    showPortal: !sponsored && !enterpriseSelfServe,
    paymentProblem,
    /** The payment method row's description: the problem to fix when there is one. */
    paymentMethodDescription: !paymentProblem
      ? 'Update your card and billing details, and see every invoice, in Stripe'
      : billing?.billingBlockedReason === 'dispute'
        ? 'Usage is paused while a payment dispute is open. Contact support to resolve it'
        : 'Payment failed. Update your payment method to resume usage',
    canOpenPortal: canManage && !fixture,
    portalPending: portal.isPending,
    openPortal,
    showCancellation: !enterprise && !sponsored,
    cancelled: billing?.cancelAtPeriodEnd === true,
    cancel: async () => {
      if (!permissions.canCancelSubscription) return
      if (fixture) {
        fixture.setSubscriptionCancellation(true)
        await summary.refetch()
        return
      }
      if (!subscriptionClient.cancel) return
      try {
        await subscriptionClient.cancel({
          returnUrl: getBaseUrl() + window.location.pathname,
          ...scope.subscriptionReference,
        })
      } catch (error) {
        logger.error('Failed to cancel subscription', { error })
        reportFailure("Couldn't cancel subscription", error)
      }
    },
    restore: async () => {
      if (!permissions.canCancelSubscription) return
      if (fixture) {
        fixture.setSubscriptionCancellation(false)
        await summary.refetch()
        return
      }
      if (!subscriptionClient.restore) return
      try {
        await subscriptionClient.restore({ ...scope.subscriptionReference })
        await summary.refetch()
      } catch (error) {
        logger.error('Failed to restore subscription', { error })
        reportFailure("Couldn't restore subscription", error)
      }
    },
    invoices: free ? [] : invoiceRows(invoiceList.data?.invoices ?? [], !fixture),
    invoicesFailed: !free && invoiceList.isError && !invoiceList.data,
    retryInvoices: () => void invoiceList.refetch(),
  }
}

interface UsageLimitOptions {
  current: number
  minimum: number
  canEdit: boolean
  /** The section's own limit write, so the field and on-demand share one pending state. */
  update: UsageLimitUpdate
}

/** The usage limit's draft in credits, saved shortly after typing stops. Limits are stored in dollars. */
export function useUsageLimitField({ current, minimum, canEdit, update }: UsageLimitOptions) {
  const [draft, setDraft] = useState<string | null>(null)
  const latestCurrent = useRef(current)
  useEffect(() => {
    latestCurrent.current = current
  })
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelPendingSave = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current)
  }
  useEffect(() => cancelPendingSave, [])
  useSettingsUnsavedGuard({
    isDirty: canEdit && draft !== null && isUsageLimitDraftDirty(draft, current),
    navigationBlocked: update.isPending,
    onDiscard: () => {
      cancelPendingSave()
      setDraft(null)
    },
  })
  const change = (next: string) => {
    setDraft(next)
    cancelPendingSave()
    if (!canEdit) return
    saveTimer.current = setTimeout(() => {
      const settle = () => setDraft((value) => (value === next ? null : value))
      const decision = resolveUsageLimitDraft(next, latestCurrent.current, minimum)
      if (decision.kind === 'settled') settle()
      if (decision.kind === 'invalid') toast.error(decision.message)
      if (decision.kind === 'save') {
        update
          .mutateAsync(decision.limitDollars)
          .then(settle, (error) => reportFailure("Couldn't update usage limit", error))
      }
    }, AUTOSAVE_DELAY_MS)
  }
  const unlimited = current >= ON_DEMAND_UNLIMITED
  return {
    value: draft ?? (unlimited ? '' : String(dollarsToCredits(current))),
    placeholder: unlimited ? 'No usage limit' : String(dollarsToCredits(current)),
    disabled: !canEdit || update.isPending,
    change,
  }
}
