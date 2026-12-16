'use client'

import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { parseAsBoolean, useQueryState } from 'nuqs'
import {
  AUTO_PAY_RETURN_PARAM,
  type OrganizationBillingSummary,
} from '@/lib/api/contracts/organization'
import { formatInvoiceAmount } from '@/lib/billing/invoices'
import { toast } from '@/lib/toast/sink'
import {
  useOrganizationPaymentMethod,
  useStartOrganizationAutoPay,
} from '@/hooks/queries/organization-payment-method'

const logger = createLogger('PlatformEnterpriseBilling')

type SelfServeTerms = NonNullable<OrganizationBillingSummary['enterpriseSelfServe']>

/**
 * How a self-serve Enterprise contract pays. Saving a card or US bank account on Stripe's page
 * switches renewals, seat true-ups and overage from emailed invoices to automatic payment; on the
 * way back the row keeps checking until Stripe's webhook has made the switch.
 */
export function useEnterprisePaymentMethod(organizationId: string, canManage: boolean) {
  const [returnedFromSetup] = useQueryState(
    AUTO_PAY_RETURN_PARAM,
    parseAsBoolean.withDefault(false)
  )
  const method = useOrganizationPaymentMethod(organizationId, {
    enabled: canManage,
    confirmingAutoPay: returnedFromSetup,
  })
  const start = useStartOrganizationAutoPay()
  const autoPay = method.data?.collectionMethod === 'charge_automatically'
  const description = !canManage
    ? 'Managed by organization admins'
    : method.isPending
      ? undefined
      : autoPay
        ? `Auto-pay · ${method.data?.paymentMethod?.label ?? 'payment method on file'}`
        : method.isConfirmingAutoPay
          ? 'Confirming payment method…'
          : 'Paid by invoice. Add a card or US bank account to pay renewals, seats and overage automatically'
  return {
    canManage,
    description,
    /** Invoice payment is the default; saving a method is the action an admin is asked to take. */
    promptAutoPay: canManage && method.isSuccess && !autoPay,
    actionLabel: autoPay ? 'Update' : 'Set up auto-pay',
    actionDisabled: !method.isSuccess || start.isPending,
    /** A failed read replaces the row with a notice the admin can retry. */
    failed: canManage && method.isError,
    retrying: method.isFetching,
    retry: () => void method.refetch(),
    setUp: () => {
      const returnUrl = new URL(window.location.href)
      returnUrl.searchParams.delete(AUTO_PAY_RETURN_PARAM)
      start.mutate(
        { organizationId, returnUrl: returnUrl.toString() },
        {
          onSuccess: ({ url }) => {
            window.location.href = url
          },
          onError: (error) => {
            logger.error('Failed to start auto-pay setup', { error })
            toast.error("Couldn't open payment setup", {
              description: getErrorMessage(error, 'Please try again in a moment.'),
            })
          },
        }
      )
    },
  }
}

/**
 * Self-serve Enterprise seat terms. Additional seats are the open true-up window's peak (a quarter,
 * or the month on a monthly contract), which the next true-up bills.
 */
export function enterpriseSeatRows(terms: SelfServeTerms, billingInterval: 'month' | 'year') {
  const window = billingInterval === 'year' ? 'quarter' : 'month'
  return [
    {
      label: 'Contracted seats',
      description: 'Seats your contract includes',
      value: terms.contractSeats.toLocaleString('en-US'),
    },
    {
      label: 'Additional seat price',
      description: 'Per seat past your contracted seats',
      value: `${formatInvoiceAmount(terms.seatPriceCents, 'usd')} per seat per month`,
    },
    {
      label: `Additional seats this ${window}`,
      description: 'Billed at the next seat true-up',
      value: terms.peakExtraSeats.toLocaleString('en-US'),
    },
  ]
}
